// What needs attention on a rental property, plus month helpers.
import { formatDate } from '../../lib/dates'
import type { RentalBill, RentalEntry, RentalProperty } from './api'
import { receiptOptional } from './categories'

export const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
export const monthLabel = (k: string) => new Date(`${k}-15T00:00:00`).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })

/** The months a bill is expected in, newest first, over the last `n` months (current month included). */
export function recentMonths(n: number, d = new Date()) {
  return Array.from({ length: n }, (_, k) => ym(new Date(d.getFullYear(), d.getMonth() - k, 1)))
}
export const monthOf = (e: RentalEntry) => (e.period_month ?? e.entry_date).slice(0, 7)

/** What needs attention: missing details (near-zero-debt rules), rent or bills not logged. */
export function rentalFlags(p: RentalProperty, bills: RentalBill[], entries: RentalEntry[], now = new Date()) {
  const flags: { text: string; tab: string }[] = []
  if (p.purchase_price_minor == null || p.land_value_minor == null)
    flags.push({ text: 'Add the purchase price and land value so depreciation can be worked out.', tab: 'details' })
  if (p.debt_status === 'unknown') flags.push({ text: 'Say whether there is a mortgage, or tick "No outstanding debt".', tab: 'details' })
  if (p.debt_status === 'has_debt') {
    const missing = [
      [!p.mortgage_lender, 'lender'], [!p.mortgage_account_mask, 'last digits of the loan number'], [p.mortgage_balance_minor == null, 'balance'],
      [p.mortgage_rate_bps == null, 'interest rate'], [p.mortgage_payment_minor == null, 'monthly payment'], [p.mortgage_due_day == null, 'due day'],
    ].filter(([x]) => x).map(([, l]) => l as string)
    if (missing.length) flags.push({ text: `Mortgage details missing: ${missing.join(', ')}.`, tab: 'details' })
  }
  if (p.lease_end && p.status === 'rented') {
    const days = Math.round((new Date(`${p.lease_end}T00:00:00`).getTime() - now.getTime()) / 86_400_000)
    if (days < 0) flags.push({ text: `The lease ended ${formatDate(p.lease_end)}. Update the lease dates.`, tab: 'details' })
    else if (days <= 60) flags.push({ text: `The lease ends ${formatDate(p.lease_end)}, in ${days} days.`, tab: 'details' })
  }
  const live = entries.filter((e) => !e.voided_at)
  if (p.status === 'rented' && p.monthly_rent_minor) {
    const cur = ym(now)
    const due = !p.rent_due_day || now.getDate() >= p.rent_due_day
    const months = recentMonths(3, now).reverse().filter((k) => (k !== cur || due) && (!p.lease_start || k >= p.lease_start.slice(0, 7)))
    const missing = months.filter((k) => !live.some((e) => e.category === 'rent' && monthOf(e) === k))
    if (missing.length) flags.push({ text: `Rent not logged for ${missing.map(monthLabel).join(', ')}.`, tab: 'money' })
  }
  const last = ym(new Date(now.getFullYear(), now.getMonth() - 1, 1))
  const unpaid = bills.filter((b) => b.active && b.frequency === 'monthly' && !live.some((e) => e.bill_id === b.id && monthOf(e) === last))
  if (unpaid.length) flags.push({ text: `No payment logged for ${monthLabel(last)}: ${unpaid.map((b) => b.name).join(', ')}.`, tab: 'bills' })
  const noReceipt = live.filter((e) => !e.receipt_path && !receiptOptional(e.category) && e.entry_date.slice(0, 4) === String(now.getFullYear())).length
  if (noReceipt) flags.push({ text: `${noReceipt} expense${noReceipt === 1 ? '' : 's'} this year without a receipt.`, tab: 'money' })
  return flags
}

