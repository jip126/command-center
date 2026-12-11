// Per-business standing: revenue versus expenses, lifetime or for one calendar year,
// and whether the monthly result is moving toward profit. Pure, so it is unit tested.
import type { CashFlowMonth } from './api'

export type MonthPoint = { month: string; inn: bigint; out: bigint; net: bigint; running: bigint }
export type Standing = {
  inn: bigint; out: bigint; net: bigint
  /** Revenue as a whole percent of expenses, or null when nothing was spent. */
  covers: number | null
  months: MonthPoint[]
  trend: 'improving' | 'slipping' | 'steady' | 'too_early'
  /** Change in average monthly net, last 3 months against the 3 before. */
  trendDelta: bigint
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

  // Trend uses the most recent months up to `current`, whatever the period shown.
  const recent = monthRange(first < current ? first : current, current).slice(-6)
  const netOf = (m: string) => BigInt(byMonth.get(m)?.in_minor ?? 0) - BigInt(byMonth.get(m)?.out_minor ?? 0)
  let trend: Standing['trend'] = 'too_early'
  let trendDelta = 0n
  if (recent.length >= 4 && rows.length > 0) {
    const half = Math.floor(recent.length / 2)
    const before = recent.slice(0, recent.length - half)
    const after = recent.slice(-half)
    const avg = (ms: string[]) => ms.reduce((a, m) => a + netOf(m), 0n) / BigInt(ms.length)
    trendDelta = avg(after) - avg(before)
    // Under a dollar a month either way counts as steady.
    trend = trendDelta > 100n ? 'improving' : trendDelta < -100n ? 'slipping' : 'steady'
  }
  return { inn, out, net: inn - out, covers, months, trend, trendDelta }
}

/** Calendar years that have any activity, newest first, always including `currentYear`. */
export function yearsWithActivity(rows: CashFlowMonth[], currentYear: number) {
  const ys = new Set(rows.map((r) => Number(r.month.slice(0, 4))))
  ys.add(currentYear)
  return [...ys].sort((a, b) => b - a)
}
