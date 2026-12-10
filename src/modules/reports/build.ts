// Pure report builders: ledger data in, ReportTable out. No floating point.
import { sum, type Cents } from '../../lib/money'
import { text, type ReportTable, type Row } from '../../lib/table'

export type Activity = {
  account_id: string; code: string; name: string; account_type: 'asset' | 'liability' | 'equity' | 'income' | 'expense'
  subtype: string; opening: Cents; debit: Cents; credit: Cents; closing: Cents
}

export type Period = { from: string; to: string }
export const periodLabel = (p: Period) => `${p.from} to ${p.to}`

/** Converts the API rows (amounts as text) to BigInt. */
export const toActivity = (rows: { account_id: string; code: string; name: string; account_type: string; subtype: string;
  opening_minor: string; debit_minor: string; credit_minor: string; closing_minor: string }[]): Activity[] =>
  rows.map((r) => ({
    account_id: r.account_id, code: r.code, name: r.name, account_type: r.account_type as Activity['account_type'],
    subtype: r.subtype, opening: BigInt(r.opening_minor), debit: BigInt(r.debit_minor), credit: BigInt(r.credit_minor),
    closing: BigInt(r.closing_minor),
  }))

const period = (a: Activity) => a.debit - a.credit // net debit in the period

export function profitAndLoss(entity: string, p: Period, rows: Activity[]) {
  const income = rows.filter((a) => a.account_type === 'income').map((a) => ({ a, v: -period(a) })).filter((x) => x.v !== 0n)
  const expense = rows.filter((a) => a.account_type === 'expense').map((a) => ({ a, v: period(a) })).filter((x) => x.v !== 0n)
  const totalIncome = sum(income.map((x) => x.v))
  const totalExpense = sum(expense.map((x) => x.v))
  const net = totalIncome - totalExpense
  const out: Row[] = [
    text(['Income', null], 'heading'),
    ...income.map((x) => text([`${x.a.code} ${x.a.name}`, x.v])),
    ...(income.length === 0 ? [text(['No income in this period', null])] : []),
    text(['Total income', totalIncome], 'subtotal'),
    text(['Expenses', null], 'heading'),
    ...expense.map((x) => text([`${x.a.code} ${x.a.name}`, x.v])),
    ...(expense.length === 0 ? [text(['No expenses in this period', null])] : []),
    text(['Total expenses', totalExpense], 'subtotal'),
    text([net < 0n ? 'Net loss' : 'Net income', net], 'total'),
  ]
  const table: ReportTable = {
    title: 'Profit and loss', subtitle: `${entity} · ${periodLabel(p)}`,
    columns: [{ header: 'Account' }, { header: 'Amount', kind: 'money' }], rows: out,
  }
  return { table, totalIncome, totalExpense, net }
}

export function balanceSheet(entity: string, asOf: string, rows: Activity[]) {
  const pick = (type: Activity['account_type'], sign: 1n | -1n) =>
    rows.filter((a) => a.account_type === type).map((a) => ({ a, v: a.closing * sign })).filter((x) => x.v !== 0n)
  const assets = pick('asset', 1n)
  const liabilities = pick('liability', -1n)
  const equity = pick('equity', -1n)
  // Income and expense not yet closed to retained earnings.
  const earnings = -sum(rows.filter((a) => a.account_type === 'income' || a.account_type === 'expense').map((a) => a.closing))
  const tA = sum(assets.map((x) => x.v))
  const tL = sum(liabilities.map((x) => x.v))
  const tE = sum(equity.map((x) => x.v)) + earnings
  const lines = (xs: { a: Activity; v: Cents }[]) => xs.map((x) => text([`${x.a.code} ${x.a.name}`, x.v]))
  const table: ReportTable = {
    title: 'Balance sheet', subtitle: `${entity} · as of ${asOf}`,
    columns: [{ header: 'Account' }, { header: 'Amount', kind: 'money' }],
    rows: [
      text(['Assets', null], 'heading'), ...lines(assets), text(['Total assets', tA], 'total'),
      text(['Liabilities', null], 'heading'), ...lines(liabilities), text(['Total liabilities', tL], 'subtotal'),
      text(['Equity', null], 'heading'), ...lines(equity), text(['Net income to date (not yet closed)', earnings]),
      text(['Total equity', tE], 'subtotal'),
      text(['Total liabilities and equity', tL + tE], 'total'),
    ],
    note: tA === tL + tE ? undefined : 'Warning: the balance sheet does not balance. Contact support before sending this to your CPA.',
  }
  return { table, balanced: tA === tL + tE, totalAssets: tA }
}

export function trialBalance(entity: string, asOf: string, rows: Activity[]): ReportTable {
  const used = rows.filter((a) => a.closing !== 0n)
  const debit = (a: Activity) => (a.closing > 0n ? a.closing : null)
  const credit = (a: Activity) => (a.closing < 0n ? -a.closing : null)
  return {
    title: 'Trial balance', subtitle: `${entity} · as of ${asOf}`,
    columns: [{ header: 'Code', width: 10 }, { header: 'Account' }, { header: 'Debit', kind: 'money' }, { header: 'Credit', kind: 'money' }],
    rows: [
      ...used.map((a) => text([a.code, a.name, debit(a), credit(a)])),
      text(['', 'Total', sum(used.map((a) => debit(a) ?? 0n)), sum(used.map((a) => credit(a) ?? 0n))], 'total'),
    ],
  }
}

export type LedgerLine = {
  entry_date: string; account_code: string; account_name: string; entry_memo: string | null; memo: string | null
  source_type: string | null; debit_minor: number | string; credit_minor: number | string; entry_id: string
}

export function generalLedger(entity: string, p: Period, lines: LedgerLine[]): ReportTable {
  const sorted = [...lines].sort((a, b) => a.account_code.localeCompare(b.account_code) || a.entry_date.localeCompare(b.entry_date))
  return {
    title: 'General ledger', subtitle: `${entity} · ${periodLabel(p)}`,
    columns: [{ header: 'Date', kind: 'date' }, { header: 'Account' }, { header: 'Description' }, { header: 'Type', width: 14 },
      { header: 'Debit', kind: 'money' }, { header: 'Credit', kind: 'money' }, { header: 'Entry', width: 12 }],
    rows: sorted.map((l) => {
      const d = BigInt(l.debit_minor)
      const c = BigInt(l.credit_minor)
      return text([l.entry_date, `${l.account_code} ${l.account_name}`, l.memo ?? l.entry_memo ?? '', l.source_type ?? '',
        d === 0n ? null : d, c === 0n ? null : c, l.entry_id.slice(0, 8)])
    }),
  }
}

export type ExpenseRow = {
  entry_date: string; vendor: string | null; memo: string | null; account_name: string; product_id: string | null
  paid_by: string | null; owner_treatment: string | null; tax_label: string | null; amount_minor: number | string
}

const paidByLabel: Record<string, string> = { entity_account: 'Business account', owner_personal: 'Owner personally', other_entity: 'Related business' }
const treatmentLabel: Record<string, string> = { contribution: 'Owner contribution', due_to_owner: 'Reimbursable to owner' }

export function expenseDetail(entity: string, p: Period, rows: ExpenseRow[], productName: (id: string | null) => string): ReportTable {
  const sorted = [...rows].sort((a, b) => a.entry_date.localeCompare(b.entry_date))
  return {
    title: 'Expense detail', subtitle: `${entity} · ${periodLabel(p)}`,
    columns: [{ header: 'Date', kind: 'date' }, { header: 'Vendor or description' }, { header: 'Category' }, { header: 'Product' },
      { header: 'Paid by' }, { header: 'Owner treatment' }, { header: 'Tax label' }, { header: 'Amount', kind: 'money' }],
    rows: [
      ...sorted.map((e) => text([e.entry_date, e.vendor ?? e.memo ?? '', e.account_name, productName(e.product_id),
        e.paid_by ? paidByLabel[e.paid_by] ?? e.paid_by : '', e.owner_treatment ? treatmentLabel[e.owner_treatment] ?? e.owner_treatment : '',
        e.tax_label ?? '', BigInt(e.amount_minor)])),
      text(['', 'Total', '', '', '', '', '', sum(sorted.map((e) => BigInt(e.amount_minor)))], 'total'),
    ],
  }
}

export function groupedSpending(title: string, entity: string, p: Period, rows: ExpenseRow[], key: (e: ExpenseRow) => string, header: string): ReportTable {
  const totals = new Map<string, Cents>()
  for (const e of rows) totals.set(key(e), (totals.get(key(e)) ?? 0n) + BigInt(e.amount_minor))
  const list = [...totals.entries()].filter(([, v]) => v !== 0n).sort((a, b) => (a[1] === b[1] ? 0 : a[1] > b[1] ? -1 : 1))
  return {
    title, subtitle: `${entity} · ${periodLabel(p)}`,
    columns: [{ header }, { header: 'Amount', kind: 'money' }],
    rows: [...list.map(([k, v]) => text([k, v])), text(['Total', sum(list.map(([, v]) => v))], 'total')],
  }
}

/** Contributions, distributions and amounts owed to the owner, from the equity and due-to-owner accounts. */
export function ownerEquity(entity: string, p: Period, rows: Activity[]): ReportTable {
  const relevant = rows.filter((a) => ['owner_contribution', 'owner_distribution', 'due_to_owner'].includes(a.subtype))
  return {
    title: 'Owner equity and amounts due to owner', subtitle: `${entity} · ${periodLabel(p)}`,
    columns: [{ header: 'Account' }, { header: 'Opening', kind: 'money' }, { header: 'Added in period', kind: 'money' },
      { header: 'Reduced in period', kind: 'money' }, { header: 'Closing', kind: 'money' }],
    // Shown in their natural (credit) direction: positive means the owner put money in or is owed money.
    rows: relevant.map((a) => a.subtype === 'owner_distribution'
      ? text([`${a.code} ${a.name}`, a.opening, a.debit, a.credit, a.closing])
      : text([`${a.code} ${a.name}`, -a.opening, a.credit, a.debit, -a.closing])),
    note: 'Distributions are shown as positive amounts taken out. Contributions and amounts due to the owner are shown as positive amounts put in or owed.',
  }
}
