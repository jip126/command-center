// Rental report tables: Schedule E summary and entry detail, shared by the Tax summary tab and the CPA package.
import { formatMoney, sum, type Cents } from '../../lib/money'
import type { ReportTable } from '../../lib/table'
import type { RentalEntry, RentalProperty } from './api'
import { monthLabel } from './flags'
import { categoryLabel, categoryOf, depreciationFor, scheduleE } from './categories'

export const addressOf = (p: RentalProperty) => [p.address_line1, p.city, [p.region, p.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ')

/** Schedule E for a year as a report table, for the Tax summary tab and the CPA package. */
export function scheduleETable(p: RentalProperty, year: number, rows: RentalEntry[]): ReportTable {
  const dep = depreciationFor(year, p)
  const lines = scheduleE(rows, dep)
  const income = lines.find((l) => l.line === 3)!.amount
  const expenses = sum(lines.filter((l) => l.line !== 3).map((l) => l.amount))
  const live = rows.filter((r) => !r.voided_at)
  const other = (c: string) => sum(live.filter((r) => r.category === c).map((r) => BigInt(r.amount_minor)))
  const hoa = other('hoa')
  return {
    title: 'Schedule E summary', subtitle: `${p.name} · ${addressOf(p)} · ${year}`,
    columns: [{ header: 'Line' }, { header: 'Item' }, { header: 'Amount', kind: 'money' }],
    rows: [
      ...lines.map((l) => ({ cells: [String(l.line), l.line === 18 && dep == null ? `${l.label} (needs purchase details)`
        : l.line === 18 ? `${l.label} (estimate)` : l.line === 19 && hoa > 0n ? `${l.label} (includes HOA dues ${formatMoney(hoa)})` : l.label, l.amount] as [string, string, Cents] })),
      { cells: ['20', 'Total expenses', expenses], style: 'total' as const },
      { cells: ['21', 'Income or (loss)', income - expenses], style: 'total' as const },
      { cells: ['', 'Paid but not deductible this year', null], style: 'heading' as const },
      { cells: ['', 'Mortgage principal', other('mortgage_principal')] },
      { cells: ['', 'Escrow deposits', other('escrow')] },
      { cells: ['', 'Improvements (to depreciate)', other('capital_improvement')] },
      { cells: ['', 'Security deposits received', other('deposit_received')] },
      { cells: ['', 'Security deposits returned', other('deposit_returned')] },
    ],
    note: 'Owned personally. Rents include late fees and kept deposits. Depreciation is an estimate (27.5 years, mid-month); the CPA sets the final figure. Check mortgage interest against Form 1098.',
  }
}

export function detailTable(p: RentalProperty, year: number, rows: RentalEntry[]): ReportTable {
  return {
    title: 'Income and expense detail', subtitle: `${p.name} · ${year}`,
    columns: [{ header: 'Date', kind: 'date' }, { header: 'Category' }, { header: 'Schedule E line' }, { header: 'Paid to / from' },
      { header: 'Note' }, { header: 'Amount', kind: 'money' }, { header: 'Receipt' }],
    rows: rows.filter((r) => !r.voided_at).sort((a, b) => a.entry_date.localeCompare(b.entry_date)).map((r) => ({ cells: [
      r.entry_date, categoryLabel(r.category), categoryOf(r.category)?.line ? String(categoryOf(r.category)!.line) : 'not deductible',
      r.payee ?? '', [r.memo, r.period_month ? `for ${monthLabel(r.period_month.slice(0, 7))}` : ''].filter(Boolean).join(' '),
      BigInt(r.amount_minor), r.receipt_name ?? '',
    ] })),
  }
}

