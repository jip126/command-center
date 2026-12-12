import type { ExpenseLine } from './api'

/**
 * One logged expense as a person thinks of it: every ledger line that came from the
 * same payment. When those lines land in more than one business, it is shared.
 */
export type LoggedExpense = {
  key: string
  date: string
  vendor: string
  lines: ExpenseLine[]
  entityIds: string[]
  shared: boolean
  total: bigint
  categories: string[]
  paidBy: string | null
  voided: boolean
  hasReceipt: boolean
  /** Recurring cost of doing business (a CODB bill payment, or a CODB category), or a one-off. */
  kind: 'codb' | 'one_off'
  /** The CODB bill it paid, when it came from one. */
  codbBill: string | null
  /** The expense detail to open for editing (any positive line opens the whole expense). */
  editId: string | null
}

/** CODB categories (7400-7499: rent, phone, internet, AI tools, utilities...) are recurring. */
export const isCodbCategory = (code: string) => code >= '7400' && code < '7500'

/** Groups register lines into logged expenses, newest first. codbBills maps a source transaction to its CODB bill. */
export function groupExpenses(lines: ExpenseLine[], codbBills: Map<string, string> = new Map()): LoggedExpense[] {
  const groups = new Map<string, ExpenseLine[]>()
  for (const l of lines) {
    const k = l.source_transaction_id ? `${l.source_transaction_id}:${l.is_voided ? 'v' : ''}` : l.entry_id
    const g = groups.get(k)
    if (g) g.push(l)
    else groups.set(k, [l])
  }
  const out: LoggedExpense[] = []
  for (const [key, ls] of groups) {
    const entityIds = [...new Set(ls.map((l) => l.entity_id))]
    const pos = ls.filter((l) => l.amount_minor > 0)
    const opener = pos.find((l) => l.expense_detail_id && !l.is_voided)
    const stx = ls.find((l) => l.source_transaction_id)?.source_transaction_id
    const codbBill = (stx && codbBills.get(stx)) || null
    out.push({
      key,
      date: ls.reduce((d, l) => (l.entry_date > d ? l.entry_date : d), ls[0].entry_date),
      vendor: ls.find((l) => l.vendor)?.vendor ?? ls.find((l) => l.memo)?.memo ?? '',
      lines: ls,
      entityIds,
      shared: entityIds.length > 1,
      total: ls.reduce((s, l) => s + BigInt(l.amount_minor), 0n),
      categories: [...new Set(ls.map((l) => l.account_name))],
      paidBy: ls.find((l) => l.paid_by)?.paid_by ?? null,
      voided: ls.some((l) => l.is_voided),
      hasReceipt: ls.some((l) => l.receipt_document_id),
      editId: opener?.expense_detail_id ?? null,
      kind: codbBill || ls.every((l) => isCodbCategory(l.account_code)) ? 'codb' : 'one_off',
      codbBill,
    })
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || a.vendor.localeCompare(b.vendor))
}

/** What the Expenses page shows; saved in the browser so the choices stick. */
export type ExpenseViewSettings = {
  scope: 'all' | 'single' | 'shared'
  /** Recurring CODB, one-off, or both. */
  kind: 'all' | 'codb' | 'one_off'
  /** Split each list into Recurring CODB and One-off groups. */
  groupByKind: boolean
  range: 'this_month' | 'last_month' | 'this_year' | 'last_year' | 'all' | 'custom'
  from: string
  to: string
  /** Businesses left out. New businesses show by default. */
  hiddenBusinesses: string[]
  category: string
  paidBy: string
  layout: 'sections' | 'list'
  /** Also list each business's share of shared expenses inside its own section. */
  includeShares: boolean
  showVoided: boolean
  columns: { category: boolean; paidBy: boolean; receipt: boolean; businesses: boolean }
}

export const defaultView: ExpenseViewSettings = {
  scope: 'all', kind: 'all', groupByKind: true, range: 'this_year', from: '', to: '', hiddenBusinesses: [], category: '', paidBy: '',
  layout: 'sections', includeShares: false, showVoided: false,
  columns: { category: true, paidBy: true, receipt: true, businesses: true },
}

/** Reads saved settings, filling anything missing (older saves) from the defaults. */
export function parseView(raw: string | null): ExpenseViewSettings {
  if (!raw) return defaultView
  try {
    const v = JSON.parse(raw) as Partial<ExpenseViewSettings>
    return { ...defaultView, ...v, columns: { ...defaultView.columns, ...(v.columns ?? {}) } }
  } catch {
    return defaultView
  }
}

const pad = (n: number) => String(n).padStart(2, '0')
const lastDay = (y: number, m: number) => new Date(y, m, 0).getDate()

/** The first and last dates (inclusive, YYYY-MM-DD) a range covers; empty means open. */
export function dateBounds(v: Pick<ExpenseViewSettings, 'range' | 'from' | 'to'>, today: string): [string, string] {
  const y = Number(today.slice(0, 4))
  const m = Number(today.slice(5, 7))
  switch (v.range) {
    case 'this_month': return [`${y}-${pad(m)}-01`, `${y}-${pad(m)}-${pad(lastDay(y, m))}`]
    case 'last_month': {
      const py = m === 1 ? y - 1 : y
      const pm = m === 1 ? 12 : m - 1
      return [`${py}-${pad(pm)}-01`, `${py}-${pad(pm)}-${pad(lastDay(py, pm))}`]
    }
    case 'this_year': return [`${y}-01-01`, `${y}-12-31`]
    case 'last_year': return [`${y - 1}-01-01`, `${y - 1}-12-31`]
    case 'custom': return [v.from, v.to]
    default: return ['', '']
  }
}

/** Applies the view's filters. A shared expense stays if any of its businesses is shown. */
export function filterExpenses(all: LoggedExpense[], v: ExpenseViewSettings, today: string, search = ''): LoggedExpense[] {
  const [from, to] = dateBounds(v, today)
  const hidden = new Set(v.hiddenBusinesses)
  const q = search.trim().toLowerCase()
  return all.filter((e) =>
    (v.showVoided || !e.voided)
    && (v.scope === 'all' || (v.scope === 'shared') === e.shared)
    && (v.kind === 'all' || v.kind === e.kind)
    && (!from || e.date >= from) && (!to || e.date <= to)
    && e.entityIds.some((id) => !hidden.has(id))
    && (!v.category || e.lines.some((l) => l.account_code === v.category))
    && (!v.paidBy || e.paidBy === v.paidBy)
    && (!q || `${e.vendor} ${e.codbBill ?? ''} ${e.categories.join(' ')} ${e.lines.map((l) => l.memo ?? '').join(' ')}`.toLowerCase().includes(q)))
}

/** This business's part of an expense. */
export const shareOf = (e: LoggedExpense, entityId: string) =>
  e.lines.filter((l) => l.entity_id === entityId).reduce((s, l) => s + BigInt(l.amount_minor), 0n)
