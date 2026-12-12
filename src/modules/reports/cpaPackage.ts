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

export type PackageOptions = {
  entities: LegalEntity[]; types: EntityType[]; period: Period; formats: ('pdf' | 'xlsx' | 'csv')[]
  includeEin: boolean; includeDocuments: boolean; productName: (id: string | null) => string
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

    const data = { entity: e.legal_name, period: p, activity, ledger, expenses, productName: o.productName }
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

  if (warnings.length) readme.push('Notes:', ...warnings.map((w) => `  - ${w}`), '')
  files['README.txt'] = strToU8(readme.join('\r\n'))
  o.onProgress('Compressing…')
  const fileName = `cpa_package_${o.entities.length === 1 ? fileSafe(o.entities[0].legal_name) + '_' : ''}${p.from}_to_${p.to}.zip`
  return { bytes: zipSync(files, { level: 6 }), fileName, warnings }
}
