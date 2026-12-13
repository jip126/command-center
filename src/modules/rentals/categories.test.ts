import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { categories, depreciationFor, scheduleE, totals } from './categories'

const sql = readFileSync(join(import.meta.dirname, '../../../supabase/migrations/20261213131500_rental_properties.sql'), 'utf8')

test('every category the app offers is allowed by the database, and the other way round', () => {
  const block = sql.slice(sql.indexOf('category text not null check'), sql.indexOf('amount_minor bigint not null'))
  const allowed = [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort()
  expect(categories.map((c) => c.code).sort()).toEqual(allowed)
})

describe('depreciation', () => {
  const house = { placed_in_service_date: null, purchase_date: '2026-06-10', purchase_price_minor: 30000000,
    closing_costs_minor: 500000, land_value_minor: 3000000 }
  test('first year uses the mid-month convention', () => {
    // basis 275,000.00; June placed in service = 6.5 months of 330
    expect(depreciationFor(2026, house)).toBe(27500000n * 13n / 660n)
  })
  test('a full year is basis / 27.5, and it never runs past the basis', () => {
    const y2 = depreciationFor(2027, house)!
    expect(y2 === 1000000n || y2 === 999999n || y2 === 1000001n).toBe(true)
    let total = 0n
    for (let y = 2026; y <= 2060; y++) total += depreciationFor(y, house)!
    expect(total).toBe(27500000n)
    expect(depreciationFor(2025, house)).toBe(0n)
  })
  test('unknown purchase details give no estimate', () => {
    expect(depreciationFor(2026, { ...house, land_value_minor: null })).toBeNull()
  })
})

test('totals and Schedule E skip voided entries and keep principal out of expenses', () => {
  const rows = [
    { category: 'rent', amount_minor: 180000, entry_date: '2026-12-01', voided_at: null },
    { category: 'late_fee', amount_minor: 5000, entry_date: '2026-12-06', voided_at: null },
    { category: 'mortgage_interest', amount_minor: 70000, entry_date: '2026-12-01', voided_at: null },
    { category: 'mortgage_principal', amount_minor: 30000, entry_date: '2026-12-01', voided_at: null },
    { category: 'lawn_care', amount_minor: 6000, entry_date: '2026-12-03', voided_at: null },
    { category: 'cleaning', amount_minor: 9000, entry_date: '2026-12-03', voided_at: null },
    { category: 'repairs', amount_minor: 99999, entry_date: '2026-12-03', voided_at: '2026-12-04T00:00:00Z' },
  ]
  expect(totals(rows)).toEqual({ income: 185000n, expenses: 85000n, net: 100000n, notDeductible: 30000n })
  const e = scheduleE(rows, 1234n)
  expect(e.find((l) => l.line === 3)!.amount).toBe(185000n)
  expect(e.find((l) => l.line === 7)!.amount).toBe(15000n)
  expect(e.find((l) => l.line === 14)!.amount).toBe(0n)
  expect(e.find((l) => l.line === 18)!.amount).toBe(1234n)
})
