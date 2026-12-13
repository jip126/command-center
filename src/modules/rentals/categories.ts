// Rental income and expense categories, mapped to Schedule E (Form 1040) lines.
// The property is owned personally, so it is reported on Schedule E, not in a business's books.
import { sum, type Cents } from '../../lib/money'

export type Kind = 'income' | 'expense' | 'not_deductible' | 'deposit'

export type Category = { code: string; label: string; kind: Kind; line?: number; hint?: string }

export const categories: Category[] = [
  { code: 'rent', label: 'Rent received', kind: 'income', line: 3 },
  { code: 'late_fee', label: 'Late fee', kind: 'income', line: 3 },
  { code: 'deposit_kept', label: 'Security deposit kept', kind: 'income', line: 3, hint: 'Kept for damage or unpaid rent' },
  { code: 'other_income', label: 'Other rental income', kind: 'income', line: 3 },
  { code: 'utilities', label: 'Utilities', kind: 'expense', line: 17, hint: 'Electricity, water, sewer, gas, trash, internet' },
  { code: 'cleaning', label: 'Cleaning', kind: 'expense', line: 7 },
  { code: 'lawn_care', label: 'Lawn care', kind: 'expense', line: 7 },
  { code: 'repairs', label: 'Repairs', kind: 'expense', line: 14, hint: 'Fixes that keep it in working order' },
  { code: 'mortgage_interest', label: 'Mortgage interest', kind: 'expense', line: 12 },
  { code: 'property_tax', label: 'Property tax', kind: 'expense', line: 16 },
  { code: 'insurance', label: 'Insurance', kind: 'expense', line: 9 },
  { code: 'hoa', label: 'HOA dues', kind: 'expense', line: 19 },
  { code: 'management', label: 'Property management fees', kind: 'expense', line: 11 },
  { code: 'supplies', label: 'Supplies', kind: 'expense', line: 15 },
  { code: 'professional_fees', label: 'Legal and professional fees', kind: 'expense', line: 10 },
  { code: 'advertising', label: 'Advertising', kind: 'expense', line: 5 },
  { code: 'commissions', label: 'Commissions', kind: 'expense', line: 8 },
  { code: 'travel', label: 'Travel to the property', kind: 'expense', line: 6 },
  { code: 'other_interest', label: 'Other interest', kind: 'expense', line: 13 },
  { code: 'other_expense', label: 'Other expense', kind: 'expense', line: 19 },
  { code: 'mortgage_principal', label: 'Mortgage principal', kind: 'not_deductible', hint: 'Pays down the loan; not an expense' },
  { code: 'escrow', label: 'Escrow deposit', kind: 'not_deductible', hint: 'Taxes and insurance count when the lender pays them' },
  { code: 'capital_improvement', label: 'Improvement (depreciated)', kind: 'not_deductible', hint: 'New roof, HVAC, appliances, additions' },
  { code: 'deposit_received', label: 'Security deposit received', kind: 'deposit', hint: 'Held for the tenant; not income' },
  { code: 'deposit_returned', label: 'Security deposit returned', kind: 'deposit' },
]

export const scheduleLines: [number, string][] = [
  [3, 'Rents received'], [5, 'Advertising'], [6, 'Auto and travel'], [7, 'Cleaning and maintenance'], [8, 'Commissions'],
  [9, 'Insurance'], [10, 'Legal and other professional fees'], [11, 'Management fees'],
  [12, 'Mortgage interest paid to banks'], [13, 'Other interest'], [14, 'Repairs'], [15, 'Supplies'], [16, 'Taxes'],
  [17, 'Utilities'], [18, 'Depreciation expense or depletion'], [19, 'Other'],
]

export const categoryOf = (code: string) => categories.find((c) => c.code === code)
export const categoryLabel = (code: string) => categoryOf(code)?.label ?? code
/** Money in to the owner: rent and other income, plus deposits received. */
export const isMoneyIn = (code: string) => ['income'].includes(categoryOf(code)?.kind ?? '') || code === 'deposit_received'

export const categoryGroups: [string, Category[]][] = [
  ['Money in', categories.filter((c) => c.kind === 'income')],
  ['Expenses', categories.filter((c) => c.kind === 'expense')],
  ['Paid, but not an expense this year', categories.filter((c) => c.kind === 'not_deductible')],
  ['Security deposits', categories.filter((c) => c.kind === 'deposit')],
]

/** Categories that don't need a receipt kept with them (the lender's statement covers them, or it's money in). */
export const receiptOptional = (code: string) =>
  ['mortgage_interest', 'mortgage_principal', 'escrow'].includes(code) || categoryOf(code)?.kind === 'income' || categoryOf(code)?.kind === 'deposit'

export type EntryLike = { category: string; amount_minor: number | string; entry_date: string; voided_at: string | null }
const live = <T extends EntryLike>(rows: T[]) => rows.filter((r) => !r.voided_at)

export function totals(rows: EntryLike[]) {
  const r = live(rows)
  const of = (k: Kind) => sum(r.filter((x) => categoryOf(x.category)?.kind === k).map((x) => BigInt(x.amount_minor)))
  const income = of('income')
  const expenses = of('expense')
  return { income, expenses, net: income - expenses, notDeductible: of('not_deductible') }
}

/**
 * Residential rental depreciation estimate: 27.5 years straight line, mid-month
 * convention. Basis = price + closing costs - land. Counted in half months so
 * the math stays in integers: a year is 24 half months, the whole life 660.
 */
export function depreciationFor(year: number, p: { placed_in_service_date: string | null; purchase_date: string | null
  purchase_price_minor: number | string | null; closing_costs_minor: number | string | null; land_value_minor: number | string | null }): Cents | null {
  const start = p.placed_in_service_date ?? p.purchase_date
  if (!start || p.purchase_price_minor == null || p.land_value_minor == null) return null
  const basis = BigInt(p.purchase_price_minor) + BigInt(p.closing_costs_minor ?? 0) - BigInt(p.land_value_minor)
  if (basis <= 0n) return 0n
  const [y, m] = start.split('-').map(Number)
  const halfMonthsBefore = (yr: number) => {
    if (yr < y) return 0
    const first = (12 - m) * 2 + 1
    return Math.min(660, yr === y ? first : first + (yr - y) * 24)
  }
  const used = (yr: number) => (basis * BigInt(halfMonthsBefore(yr))) / 660n
  return used(year) - used(year - 1)
}

/** Schedule E lines for one year, depreciation included when it can be estimated. */
export function scheduleE(rows: EntryLike[], depreciation: Cents | null) {
  const r = live(rows)
  return scheduleLines.map(([line, label]) => {
    const amount = line === 18 ? (depreciation ?? 0n)
      : sum(r.filter((x) => categoryOf(x.category)?.line === line).map((x) => BigInt(x.amount_minor)))
    return { line, label, amount }
  })
}
