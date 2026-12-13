import { expect, test } from 'vitest'
import type { RentalBill, RentalEntry, RentalProperty } from './api'
import { rentalFlags } from './flags'

const house = {
  id: 'p', name: 'American Holly Ln', status: 'rented', monthly_rent_minor: 250000, rent_due_day: 1,
  lease_start: '2026-05-01', lease_end: '2027-04-30', purchase_price_minor: null, land_value_minor: null,
  debt_status: 'has_debt', mortgage_lender: 'Freedom Home Mortgage', mortgage_account_mask: null, mortgage_balance_minor: null,
  mortgage_rate_bps: null, mortgage_payment_minor: null, mortgage_due_day: null,
} as unknown as RentalProperty
const bill = { id: 'b1', name: 'Lawn care', category: 'lawn_care', frequency: 'monthly', active: true } as RentalBill
const e = (x: Partial<RentalEntry>) => ({ id: Math.random().toString(), property_id: 'p', amount_minor: 100, payee: null, memo: null,
  bill_id: null, period_month: null, group_id: null, receipt_path: null, receipt_name: null, voided_at: null, entry_date: '2026-12-01', category: 'rent', ...x }) as RentalEntry
const now = new Date(2026, 11, 13)

test('a new property flags purchase details, mortgage details, rent and bills', () => {
  const texts = rentalFlags(house, [bill], [], now).map((f) => f.text)
  expect(texts[0]).toMatch(/purchase price/)
  expect(texts[1]).toMatch(/last digits.*balance.*interest rate.*monthly payment.*due day/)
  expect(texts[1]).not.toMatch(/lender/)
  expect(texts).toContain('Rent not logged for Oct 2026, Nov 2026, Dec 2026.')
  expect(texts).toContain('No payment logged for Nov 2026: Lawn care.')
})

test('logged rent and bill payments clear their flags; voided ones do not', () => {
  const rows = ['2026-10-01', '2026-11-01', '2026-12-01'].map((d) => e({ entry_date: d, period_month: d }))
  rows.push(e({ category: 'lawn_care', bill_id: 'b1', entry_date: '2026-11-20', period_month: '2026-11-01', voided_at: '2026-11-21' }))
  let texts = rentalFlags(house, [bill], rows, now).map((f) => f.text)
  expect(texts.some((t) => t.startsWith('Rent not logged'))).toBe(false)
  expect(texts).toContain('No payment logged for Nov 2026: Lawn care.')
  rows.push(e({ category: 'lawn_care', bill_id: 'b1', entry_date: '2026-12-02', period_month: '2026-11-01', receipt_path: 'x' }))
  texts = rentalFlags(house, [bill], rows, now).map((f) => f.text)
  expect(texts.some((t) => t.startsWith('No payment'))).toBe(false)
})
