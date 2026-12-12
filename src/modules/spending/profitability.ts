// Per-business standing: revenue versus expenses, lifetime or for one calendar year,
// month by month. Pure, so it is unit tested.
import type { CashFlowMonth } from './api'

export type MonthPoint = { month: string; inn: bigint; out: bigint; net: bigint; running: bigint }
export type Standing = {
  inn: bigint; out: bigint; net: bigint
  /** Revenue as a whole percent of expenses, or null when nothing was spent. */
  covers: number | null
  months: MonthPoint[]
}

/** Every month from `from` to `to` inclusive, as YYYY-MM. */
export function monthRange(from: string, to: string) {
  const out: string[] = []
  let [y, m] = from.split('-').map(Number)
  const [ty, tm] = to.split('-').map(Number)
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`)
    if (++m > 12) { m = 1; y++ }
  }
  return out
}

/**
 * `year` null = lifetime (from the business's first month with activity), otherwise
 * January of that year through December, or through `current` month for this year.
 * The running total starts at zero at the start of the period.
 */
export function standing(rows: CashFlowMonth[], year: number | null, current: string): Standing {
  const byMonth = new Map(rows.map((r) => [r.month, r]))
  const first = rows.length ? rows.map((r) => r.month).sort()[0] : current
  const start = year === null ? (first < current ? first : current) : `${year}-01`
  const end = year === null || `${year}-12` >= current ? current : `${year}-12`
  let running = 0n
  const months = start > end ? [] : monthRange(start, end).map((month) => {
    const r = byMonth.get(month)
    const inn = BigInt(r?.in_minor ?? 0)
    const out = BigInt(r?.out_minor ?? 0)
    running += inn - out
    return { month, inn, out, net: inn - out, running }
  })
  const inn = months.reduce((a, p) => a + p.inn, 0n)
  const out = months.reduce((a, p) => a + p.out, 0n)
  const covers = out > 0n ? Number((inn * 100n) / out) : null

  return { inn, out, net: inn - out, covers, months }
}

/** Calendar years that have any activity, newest first, always including `currentYear`. */
export function yearsWithActivity(rows: CashFlowMonth[], currentYear: number) {
  const ys = new Set(rows.map((r) => Number(r.month.slice(0, 4))))
  ys.add(currentYear)
  return [...ys].sort((a, b) => b - a)
}
