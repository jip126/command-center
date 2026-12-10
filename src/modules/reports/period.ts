import { today } from '../../lib/dates'

export type Preset = 'this_month' | 'last_month' | 'this_quarter' | 'last_quarter' | 'this_year' | 'last_year' | 'custom'

export const presets: readonly (readonly [Preset, string])[] = [
  ['this_month', 'This month'], ['last_month', 'Last month'], ['this_quarter', 'This quarter'], ['last_quarter', 'Last quarter'],
  ['this_year', 'This year'], ['last_year', 'Last year'], ['custom', 'Custom dates'],
]

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate() // m is 1-based

/** Calendar date ranges (fiscal years that don't end in December use custom dates). */
export function range(p: Exclude<Preset, 'custom'>, now = today()): { from: string; to: string } {
  const [y, m] = now.split('-').map(Number)
  const q = Math.floor((m - 1) / 3)
  switch (p) {
    case 'this_month': return { from: iso(y, m, 1), to: iso(y, m, lastDay(y, m)) }
    case 'last_month': {
      const [yy, mm] = m === 1 ? [y - 1, 12] : [y, m - 1]
      return { from: iso(yy, mm, 1), to: iso(yy, mm, lastDay(yy, mm)) }
    }
    case 'this_quarter': return { from: iso(y, q * 3 + 1, 1), to: iso(y, q * 3 + 3, lastDay(y, q * 3 + 3)) }
    case 'last_quarter': {
      const [yy, qq] = q === 0 ? [y - 1, 3] : [y, q - 1]
      return { from: iso(yy, qq * 3 + 1, 1), to: iso(yy, qq * 3 + 3, lastDay(yy, qq * 3 + 3)) }
    }
    case 'this_year': return { from: iso(y, 1, 1), to: iso(y, 12, 31) }
    case 'last_year': return { from: iso(y - 1, 1, 1), to: iso(y - 1, 12, 31) }
  }
}
