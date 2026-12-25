import { expect, test } from 'vitest'
import { openMonth } from './sharedBills'

const bill = { id: 'a', billing_frequency: 'monthly' }
const p = (period_month: string, bill_id = 'a') => ({ bill_id, period_month, payment_id: period_month + bill_id })

test('a second bill in a month counts for the next month, into the next year', () => {
  expect(openMonth(bill, '2026-12-01', [])).toBe('2026-12-01')
  expect(openMonth(bill, '2026-12-01', [p('2026-12-01', 'other')])).toBe('2026-12-01')
  expect(openMonth(bill, '2026-12-01', [p('2026-12-01')])).toBe('2027-01-01')
  // Next month taken too, or not a monthly bill: left as it is.
  expect(openMonth(bill, '2026-12-01', [p('2026-12-01'), p('2027-01-01')])).toBe('2026-12-01')
  expect(openMonth({ id: 'a', billing_frequency: 'quarterly' }, '2026-12-01', [p('2026-12-01')])).toBe('2026-12-01')
  // Editing that month's own bill doesn't push it on.
  expect(openMonth(bill, '2026-12-01', [p('2026-12-01')], '2026-12-01a')).toBe('2026-12-01')
})
