// Builds the CPA package: one folder per business with statements (PDF and
// Excel), detail as CSV, a company summary and, optionally, document files.
import { strToU8, zipSync } from 'fflate'
import { db, unwrap } from '../../lib/supabase'
import { toCsv, fileSafe, type ReportTable } from '../../lib/table'
import { toXlsx } from '../../lib/xlsx'
import type { EntityType, LegalEntity } from '../entities/types'
import { fetchActivity, fetchExpenses, fetchLedger } from './api'
import { balanceSheet, type Period } from './build'
import { buildReport, reportList, type ReportKey } from './catalog'
import { downloadReceipt, fetchRentalEntries, type RentalProperty } from '../rentals/api'
import { receiptOptional } from '../rentals/categories'
import { addressOf, detailTable, scheduleETable } from '../rentals/report'

export type PackageOptions = {
  entities: LegalEntity[]; types: EntityType[]; period: Period; formats: ('pdf' | 'xlsx' | 'csv')[]
  includeEin: boolean; includeDocuments: boolean
  /** Personally owned rental properties, reported on Schedule E (Patrick 2026-12-13). */
  rentals?: RentalProperty[]
  onProgress: (message: string) => void
}

const statementKeys: ReportKey[] = ['pnl', 'balance', 'trial', 'owner']
const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

type Txn = { transaction_date: string; description: string; payee: string | null; amount_minor: number | string; status: string; source: string
  review_status: string; kind: string | null; financial_accounts: { nickname: string; mask: string | null } | null }

function transactionsTable(entity: string, p: Period, rows: Txn[]): ReportTable {
  return {
    title: 'Bank and card transactions', subtitle: `${entity} · ${p.from} to ${p.to}`,
    columns: [{ header: 'Date', kind: 'date' }, { header: 'Account' }, { header: 'Description' }, { header: 'Amount', kind: 'money' },
      { header: 'Review' }, { header: 'Treated as' }],
    rows: rows.map((t) => ({ cells: [t.transaction_date,
      t.financial_accounts ? `${t.financial_accounts.nickname}${t.financial_accounts.mask ? ` ${t.financial_accounts.mask}` : ''}` : '',
      t.payee ? `${t.payee} · ${t.description}` : t.description, BigInt(t.amount_minor), t.review_status.replaceAll('_', ' '), t.kind ?? ''] })),
    note: 'Negative amounts are money out. Transfers between accounts and credit card payments are not expenses.',
  }
}

export async function buildCpaPackage(o: PackageOptions): Promise<{ bytes: Uint8Array; fileName: string; warnings: string[] }> {
  const files: Record<string, Uint8Array> = {}
  const warnings: string[] = []
  const p = o.period
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ')
  const readme: string[] = [
    'CPA package', `Period: ${p.from} to ${p.to}`, `Generated: ${stamp} UTC`, '',
    'Each folder holds one business. Every business keeps its own books; nothing is consolidated.',
    'Amounts come from the posted double-entry ledger. Management cost splits are not part of the books and are not included.',
    'Owner-paid expenses are recorded as owner contributions or as amounts due to the owner, as noted in the expense detail.',
    '', 'Contents per business:',
    '  company.txt                  Company details' + (o.includeEin ? ', including the EIN' : ' (EIN not included)'),
    ...(o.formats.includes('pdf') ? ['  financial_statements.pdf     Profit and loss, balance sheet, trial balance, owner equity'] : []),
    ...(o.formats.includes('xlsx') ? ['  workbook.xlsx                All reports and detail, one sheet each'] : []),
    ...(o.formats.includes('csv') ? ['  csv/                         Each report and detail file as CSV'] : []),
    ...(o.includeDocuments ? ['  documents/                   Documents dated in the period, plus formation, agreement and tax documents',
      '  receipts/                    Receipts and bills for expenses dated in the period'] : []),
    '',
  ]

  for (const e of o.entities) {
    const folder = fileSafe(e.legal_name)
    o.onProgress(`Reading ${e.legal_name}…`)
    const [activity, ledger, expenses, allTxns] = await Promise.all([
      fetchActivity(e.id, p.from, p.to), fetchLedger(e.id, p.from, p.to), fetchExpenses(e.id, p.from, p.to),
      unwrap<Txn[]>(db().from('source_transactions')
        .select('transaction_date, description, payee, amount_minor, status, source, review_status, kind, financial_accounts!inner(nickname, mask, entity_id)')
        .eq('financial_accounts.entity_id', e.id).is('removed_at', null)
        .gte('transaction_date', p.from).lte('transaction_date', p.to).order('transaction_date').limit(20000)
        .overrideTypes<Txn[], { merge: false }>()),
    ])
    // A manual entry that was later changed or removed isn't a real transaction; bank lines always stay.
    const txns = allTxns.filter((t) => !(t.source === 'manual' && t.review_status === 'ignored'))
    if (!balanceSheet(e.legal_name, p.to, activity).balanced) warnings.push(`${e.legal_name}: the balance sheet does not balance.`)
    const unreviewed = txns.filter((t) => t.review_status === 'unreviewed').length
    if (unreviewed > 0) warnings.push(`${e.legal_name}: ${unreviewed} transaction${unreviewed === 1 ? '' : 's'} still need review.`)

    const data = { entity: e.legal_name, period: p, activity, ledger, expenses }
    const tables = reportList.map(([k]) => ({ key: k, table: buildReport(k, data) }))
    tables.push({ key: 'transactions' as ReportKey, table: transactionsTable(e.legal_name, p, txns) })

    // Company summary. The EIN is only read from the database when it was asked for.
    const company = [
      e.legal_name, ...(e.dba ? [`DBA: ${e.dba}`] : []),
      `Entity type: ${o.types.find((t) => t.id === e.entity_type_id)?.name ?? 'Not set'}`,
      `Formed: ${e.formation_jurisdiction ?? '—'}${e.formation_date ? `, ${e.formation_date}` : ''}`,
      `Fiscal year ends: ${months[(e.fiscal_year_end_month ?? 12) - 1]}`, `Reporting basis: ${e.reporting_basis}`,
    ]
    if (o.includeEin) {
      const ids = await unwrap<{ kind: string; value: string }[]>(db().from('entity_identifiers').select('kind, value').eq('entity_id', e.id))
      const ein = ids.find((i) => i.kind === 'ein')
      company.push(`EIN: ${ein?.value ?? 'not recorded'}`)
      for (const i of ids.filter((x) => x.kind === 'duns')) company.push(`DUNS: ${i.value}`)
    }
    files[`${folder}/company.txt`] = strToU8(company.join('\r\n') + '\r\n')

    if (o.formats.includes('pdf')) {
      o.onProgress(`Writing PDF for ${e.legal_name}…`)
      const { toPdf } = await import('../../lib/pdf')
      files[`${folder}/financial_statements.pdf`] = await toPdf(
        tables.filter((t) => statementKeys.includes(t.key)).map((t) => t.table), `${e.legal_name} · ${p.from} to ${p.to}`)
    }
    if (o.formats.includes('xlsx')) {
      files[`${folder}/workbook.xlsx`] = toXlsx(tables.map((t) => ({ sheet: t.table.title, table: t.table })))
    }
    if (o.formats.includes('csv')) {
      for (const t of tables) files[`${folder}/csv/${fileSafe(t.table.title)}.csv`] = strToU8('﻿' + toCsv(t.table))
    }

    if (o.includeDocuments) {
      const docs = await unwrap<{ id: string; title: string; category: string; document_date: string | null }[]>(
        db().from('documents').select('id, title, category, document_date').eq('entity_id', e.id).is('archived_at', null))
      const wanted = docs.filter((d) => (d.document_date && d.document_date >= p.from && d.document_date <= p.to)
        || ['formation', 'operating_agreement', 'tax'].includes(d.category))
      for (const [i, d] of wanted.entries()) {
        o.onProgress(`Adding documents for ${e.legal_name} (${i + 1} of ${wanted.length})…`)
        const v = (await unwrap<{ storage_path: string; file_name: string }[]>(db().from('document_versions')
          .select('storage_path, file_name').eq('document_id', d.id).order('version_no', { ascending: false }).limit(1)))[0]
        if (!v) continue
        const { data, error } = await db().storage.from('documents').download(v.storage_path)
        if (error || !data) { warnings.push(`${e.legal_name}: could not add "${d.title}".`); continue }
        const ext = v.file_name.includes('.') ? v.file_name.slice(v.file_name.lastIndexOf('.')) : ''
        const path = d.category === 'receipt'
          ? `${folder}/receipts/${fileSafe(d.title)}_${d.id.slice(0, 6)}${ext}`
          : `${folder}/documents/${fileSafe(d.category)}_${fileSafe(d.title)}_${d.id.slice(0, 6)}${ext}`
        files[path] = new Uint8Array(await data.arrayBuffer())
      }
    }
  }

  for (const r of o.rentals ?? []) await addRental(r, o, files, warnings, readme)

  if (warnings.length) readme.push('Notes:', ...warnings.map((w) => `  - ${w}`), '')
  files['README.txt'] = strToU8(readme.join('\r\n'))
  o.onProgress('Compressing…')
  const only = o.entities.length === 1 && !(o.rentals ?? []).length ? fileSafe(o.entities[0].legal_name) + '_'
    : !o.entities.length && (o.rentals ?? []).length === 1 ? `rental_${fileSafe(o.rentals![0].name)}_` : ''
  const fileName = `cpa_package_${only}${p.from}_to_${p.to}.zip`
  return { bytes: zipSync(files, { level: 6 }), fileName, warnings }
}

const yearsIn = (p: Period) => {
  const out: number[] = []
  for (let y = Number(p.from.slice(0, 4)); y <= Number(p.to.slice(0, 4)); y++) out.push(y)
  return out
}

/** A rental property's folder: Schedule E summary per year, full detail, property facts and receipts. */
async function addRental(r: RentalProperty, o: PackageOptions, files: Record<string, Uint8Array>, warnings: string[], readme: string[]) {
  const p = o.period
  const folder = `rental_${fileSafe(r.name)}`
  o.onProgress(`Reading ${r.name}…`)
  const rows = await fetchRentalEntries(r.id, p.from, p.to)
  const years = yearsIn(p)
  const tables: ReportTable[] = years.flatMap((y) => {
    const inYear = rows.filter((x) => x.entry_date.startsWith(String(y)))
    return [scheduleETable(r, y, inYear), detailTable(r, y, inYear)].map((t) => ({ ...t, title: years.length > 1 ? `${t.title} ${y}` : t.title }))
  })
  if (r.purchase_price_minor == null || r.land_value_minor == null) warnings.push(`${r.name}: purchase price or land value missing, so depreciation is not estimated.`)
  const missing = rows.filter((x) => !x.receipt_path && !receiptOptional(x.category)).length
  if (missing) warnings.push(`${r.name}: ${missing} expense${missing === 1 ? '' : 's'} without a receipt.`)

  const cents = (v: number | null) => (v == null ? 'not recorded' : `$${(v / 100).toFixed(2)}`)
  files[`${folder}/property.txt`] = strToU8([
    `Rental property: ${r.name}`, `Address: ${addressOf(r)}`,
    r.ownership === 'llc' ? 'Owner: held by an LLC' : 'Owner: held personally (Schedule E)',
    `Purchased: ${r.purchase_date ?? 'not recorded'}`, `First rented out: ${r.placed_in_service_date ?? 'not recorded'}`,
    `Purchase price: ${cents(r.purchase_price_minor)}`, `Closing costs added to basis: ${cents(r.closing_costs_minor)}`,
    `Land value: ${cents(r.land_value_minor)}`,
    `Rent: ${cents(r.monthly_rent_minor)} a month; lease ${r.lease_start ?? '?'} to ${r.lease_end ?? '?'}`,
    `Managed by: ${r.managed_by || 'owner (self-managed)'}`,
    r.debt_status === 'none' ? 'Mortgage: none' : `Mortgage: ${r.mortgage_lender ?? 'lender not recorded'}${r.mortgage_account_mask ? ` ending ${r.mortgage_account_mask}` : ''}`
      + `${r.mortgage_rate_bps != null ? `, ${(r.mortgage_rate_bps / 100).toFixed(2)}%` : ''}${r.mortgage_escrow ? ', taxes and insurance through escrow' : ''}`,
  ].join('\r\n') + '\r\n')
  if (o.formats.includes('pdf')) {
    const { toPdf } = await import('../../lib/pdf')
    files[`${folder}/schedule_e_summary.pdf`] = await toPdf(tables.filter((t) => t.title.startsWith('Schedule E')), `${r.name} · ${p.from} to ${p.to}`)
  }
  if (o.formats.includes('xlsx')) files[`${folder}/workbook.xlsx`] = toXlsx(tables.map((t) => ({ sheet: t.title, table: t })))
  if (o.formats.includes('csv')) for (const t of tables) files[`${folder}/csv/${fileSafe(t.title)}.csv`] = strToU8('﻿' + toCsv(t))
  if (o.includeDocuments) {
    const withReceipts = rows.filter((x) => x.receipt_path)
    const done = new Set<string>()
    for (const [i, x] of withReceipts.entries()) {
      if (done.has(x.receipt_path!)) continue
      done.add(x.receipt_path!)
      o.onProgress(`Adding receipts for ${r.name} (${i + 1} of ${withReceipts.length})…`)
      const bytes = await downloadReceipt(x.receipt_path!)
      if (!bytes) { warnings.push(`${r.name}: could not add receipt "${x.receipt_name}".`); continue }
      const name = x.receipt_name ?? 'receipt'
      const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')) : ''
      files[`${folder}/receipts/${x.entry_date}_${fileSafe(name.replace(/\.[^.]+$/, ''))}_${x.id.slice(0, 6)}${ext}`] = bytes
    }
  }
  if (!readme.includes('Rental property folders (rental_...):')) readme.push('Rental property folders (rental_...):',
    '  Owned personally and reported on Schedule E, not part of any business. property.txt has purchase and mortgage facts;',
    '  schedule_e_summary has totals by Schedule E line; the workbook adds every entry. Depreciation is an estimate.', '')
}
