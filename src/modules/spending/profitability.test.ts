import { describe, expect, test } from 'vitest'
import { monthRange, standing, yearsWithActivity } from './profitability'

const row = (month: string, i: number, o: number) => ({ entity_id: 'a', month, in_minor: i, out_minor: o })

describe('profitability', () => {
  test('monthRange crosses years', () => {
    expect(monthRange('2025-11', '2026-02')).toEqual(['2025-11', '2025-12', '2026-01', '2026-02'])
  })

  test('lifetime runs from the first active month with gaps filled', () => {
    const s = standing([row('2026-08', 0, 5000), row('2026-10', 2000, 3000)], null, '2026-12')
    expect(s.months.map((m) => m.month)).toEqual(['2026-08', '2026-09', '2026-10', '2026-11', '2026-12'])
    expect(s.inn).toBe(2000n)
    expect(s.out).toBe(8000n)
    expect(s.net).toBe(-6000n)
    expect(s.covers).toBe(25)
    expect(s.months.at(-1)!.running).toBe(-6000n)
  })

  test('a calendar year starts its running total at zero and stops at the current month', () => {
    const rows = [row('2025-12', 0, 10000), row('2026-01', 500, 1000)]
    const s = standing(rows, 2026, '2026-03')
    expect(s.months.map((m) => m.month)).toEqual(['2026-01', '2026-02', '2026-03'])
    expect(s.net).toBe(-500n)
    expect(standing(rows, 2025, '2026-03').months).toHaveLength(12)
  })

  test('trend compares the last 3 months with the 3 before', () => {
    const rows = [
      row('2026-07', 0, 3000), row('2026-08', 0, 3000), row('2026-09', 0, 3000),
      row('2026-10', 2000, 3000), row('2026-11', 2500, 3000), row('2026-12', 3500, 3000),
    ]
    const s = standing(rows, null, '2026-12')
    expect(s.trend).toBe('improving')
    expect(s.trendDelta).toBe(2667n)
    expect(standing([row('2026-11', 0, 100)], null, '2026-12').trend).toBe('too_early')
    expect(standing([], null, '2026-12').covers).toBeNull()
  })

  test('years include the current one', () => {
    expect(yearsWithActivity([row('2025-03', 1, 1)], 2026)).toEqual([2026, 2025])
  })
})
