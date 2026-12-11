import { useState } from 'react'
import { Link } from 'react-router-dom'
import { formatMoney } from '../../lib/money'
import { today } from '../../lib/dates'
import { Badge, Td } from '../../ui/kit'
import { stageLabel, type LegalEntity } from '../entities/types'
import { useCashFlowMonthly } from './api'
import { standing, yearsWithActivity, type MonthPoint, type Standing } from './profitability'

const monthLabel = (m: string, short = false) =>
  new Date(`${m}-15T00:00:00`).toLocaleDateString('en-US', short ? { month: 'short' } : { month: 'short', year: 'numeric' })
const signed = (c: bigint) => (c > 0n ? `+${formatMoney(c)}` : formatMoney(c))
const netTone = (c: bigint) => (c < 0n ? 'text-attention' : c > 0n ? 'text-good' : '')

/** Dashboard: each business's revenue versus expenses, lifetime or for one calendar year. */
export function ProfitabilityOverview({ entities }: { entities: LegalEntity[] }) {
  const monthly = useCashFlowMonthly()
  const current = today().slice(0, 7)
  const thisYear = Number(current.slice(0, 4))
  const [period, setPeriod] = useState<number | null>(null)
  if (entities.length === 0) return null
  const rows = monthly.data ?? []
  const years = yearsWithActivity(rows, thisYear)
  const per = entities.map((e) => ({ e, s: standing(rows.filter((r) => r.entity_id === e.id), period, current) }))
  const total = per.reduce((a, { s }) => ({ inn: a.inn + s.inn, out: a.out + s.out }), { inn: 0n, out: 0n })
  const profitable = per.filter(({ s }) => s.inn > 0n && s.net >= 0n).length

  return (
    <section className="mt-10">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Profitability</h2>
          <p className="text-sm text-muted">
            Revenue versus expenses for each business, {period === null ? 'since its first recorded activity' : `in ${period}${period === thisYear ? ' so far' : ''}`}.
          </p>
        </div>
        <div className="flex flex-wrap gap-1 rounded-xl bg-stone-100 p-1 text-sm" role="group" aria-label="Period">
          {[null, ...years].map((y) => (
            <button key={y ?? 'all'} onClick={() => setPeriod(y)} aria-pressed={period === y}
              className={`rounded-lg px-3 py-1.5 ${period === y ? 'bg-card font-medium shadow-sm' : 'text-muted'}`}>
              {y === null ? 'All time' : y}
            </button>
          ))}
        </div>
      </div>

      <div className="mb-3 grid gap-3 sm:grid-cols-4">
        <Mini label="Revenue" value={formatMoney(total.inn)} />
        <Mini label="Expenses" value={formatMoney(total.out)} />
        <Mini label="Net, all businesses" value={signed(total.inn - total.out)} tone={netTone(total.inn - total.out)} />
        <Mini label="Profitable" value={`${profitable} of ${entities.length}`} />
      </div>

      {monthly.isLoading ? <p className="text-sm text-muted">Loading…</p> : monthly.isError ? (
        <p className="text-sm text-problem">Could not load revenue and expenses. Try refreshing.</p>
      ) : (
        <div className="space-y-3">
          {per.map(({ e, s }) => <ProfitRow key={e.id} entity={e} s={s} lifetime={period === null} />)}
        </div>
      )}
      <p className="mt-3 text-xs text-muted">
        Same numbers as each business's Cash Flow tab: revenue is deposits into its accounts; expenses are everything logged plus unsorted
        withdrawals. Transfers and owner contributions or draws never count. Trend compares the average monthly result of the last 3 months with the 3 before.
      </p>
    </section>
  )
}

function Mini({ label, value, tone = '' }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-2xl border border-line bg-card px-4 py-3">
      <p className="text-xs text-muted">{label}</p>
      <p className={`tabular mt-0.5 text-lg font-semibold ${tone}`}>{value}</p>
    </div>
  )
}

function TrendChip({ s }: { s: Standing }) {
  const per = `${formatMoney(s.trendDelta < 0n ? -s.trendDelta : s.trendDelta)} a month`
  if (s.trend === 'improving') return <span title={`Monthly result up ${per}`}><Badge tone="good">↗ Improving</Badge></span>
  if (s.trend === 'slipping') return <span title={`Monthly result down ${per}`}><Badge tone="attention">↘ Slipping</Badge></span>
  if (s.trend === 'steady') return <Badge>→ Steady</Badge>
  return <span className="text-xs text-muted">Too early for a trend</span>
}

function summary(s: Standing) {
  if (s.inn === 0n && s.out === 0n) return 'No revenue or expenses yet'
  if (s.inn === 0n) return 'No revenue yet'
  if (s.net >= 0n) return s.out === 0n ? 'Revenue with no expenses' : `Profitable · revenue ${s.covers}% of expenses`
  return `Revenue covers ${s.covers}% of expenses`
}

function ProfitRow({ entity, s, lifetime }: { entity: LegalEntity; s: Standing; lifetime: boolean }) {
  const [open, setOpen] = useState(false)
  const active = [...s.months].reverse().filter((m) => m.inn !== 0n || m.out !== 0n)
  return (
    <div className="rounded-2xl border border-line bg-card shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
      <button className="flex w-full flex-wrap items-center gap-x-6 gap-y-2 px-5 py-4 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="flex min-w-0 flex-1 basis-56 items-start gap-3">
          <span className={`mt-0.5 text-muted transition-transform ${open ? 'rotate-90' : ''}`}>›</span>
          <span className="min-w-0">
            <span className="block truncate font-semibold">{entity.legal_name}</span>
            <span className="block truncate text-sm text-muted">{stageLabel(entity.stage)} · {summary(s)}</span>
          </span>
        </span>
        <Figure label="Revenue" value={formatMoney(s.inn)} />
        <Figure label="Expenses" value={formatMoney(s.out)} />
        <Figure label="Net" value={signed(s.net)} tone={netTone(s.net)} />
        <Sparkline months={s.months} />
        <span className="w-32 shrink-0 text-right"><TrendChip s={s} /></span>
      </button>
      {open && (
        <div className="border-t border-line px-5 py-4">
          <p className="mb-2 text-sm font-medium">{lifetime ? 'Running total since the start' : 'Running total for the year'}</p>
          <RunningChart months={s.months} />
          <div className="mt-4">
            {active.length === 0 ? <p className="text-sm text-muted">No revenue or expenses in this period.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-muted">
                      {['Month', 'Revenue', 'Expenses', 'Net', 'Running total'].map((h, i) => (
                        <th key={h} className={`px-3 py-2 font-medium ${i ? 'text-right' : 'text-left'}`}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {active.map((m) => (
                      <tr key={m.month}>
                        <Td>{monthLabel(m.month)}</Td>
                        <Td className="tabular text-right">{formatMoney(m.inn)}</Td>
                        <Td className="tabular text-right">{formatMoney(m.out)}</Td>
                        <Td className={`tabular text-right ${netTone(m.net)}`}>{signed(m.net)}</Td>
                        <Td className={`tabular text-right ${netTone(m.running)}`}>{signed(m.running)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <Link to={`/b/${entity.id}/cash-flow`} className="mt-3 inline-block text-sm text-accent">Open Cash Flow for {entity.legal_name} →</Link>
        </div>
      )}
    </div>
  )
}

function Figure({ label, value, tone = '' }: { label: string; value: string; tone?: string }) {
  return (
    <span className="w-28 shrink-0 text-right">
      <span className="block text-xs text-muted">{label}</span>
      <span className={`tabular block font-medium ${tone}`}>{value}</span>
    </span>
  )
}

const toNum = (c: bigint) => Number(c) / 100

/** Running total as a tiny line, with a dashed break-even line. */
function Sparkline({ months }: { months: MonthPoint[] }) {
  const W = 96, H = 32, pad = 3
  if (months.length < 2 || months.every((m) => m.inn === 0n && m.out === 0n)) return <span className="hidden shrink-0 md:block" style={{ width: W }} />
  const vals = months.map((m) => toNum(m.running))
  const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals)
  const y = (v: number) => (hi === lo ? H / 2 : pad + ((hi - v) / (hi - lo)) * (H - 2 * pad))
  const x = (i: number) => (i / (months.length - 1)) * W
  const d = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="hidden shrink-0 md:block" role="img"
      aria-label={`Running total from ${signed(months[0].running)} to ${signed(months.at(-1)!.running)}`}>
      <line x1={0} x2={W} y1={y(0)} y2={y(0)} stroke="var(--color-line)" strokeDasharray="3 3" />
      <path d={d} fill="none" stroke="var(--color-accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}

/** Running total by month with a break-even line and a hover tooltip. */
function RunningChart({ months }: { months: MonthPoint[] }) {
  const [hover, setHover] = useState<number | null>(null)
  if (months.length === 0) return <p className="text-sm text-muted">No months in this period.</p>
  const W = 960, H = 220, L = 84, R = 12, T = 12, B = 28
  const vals = months.map((m) => toNum(m.running))
  const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals)
  const span = hi - lo || 1
  const y = (v: number) => T + ((hi - v) / span) * (H - T - B)
  const step = months.length > 1 ? (W - L - R) / (months.length - 1) : 0
  const x = (i: number) => (months.length > 1 ? L + i * step : (L + W - R) / 2)
  const d = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')
  const every = Math.max(1, Math.ceil(months.length / 12))
  const money = (v: number) => signed(BigInt(Math.round(v * 100)))
  const ticks = [...new Set([hi, 0, lo])]
  const h = hover === null ? null : months[hover]
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Running total of revenue minus expenses by month"
        onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="var(--color-line)" strokeDasharray={t === 0 ? undefined : '2 4'} />
            <text x={L - 8} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--color-muted)">{t === 0 ? 'Break even' : money(t)}</text>
          </g>
        ))}
        {months.map((m, i) => i % every === 0 && (
          <text key={m.month} x={x(i)} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--color-muted)">
            {m.month.endsWith('-01') || i === 0 ? monthLabel(m.month) : monthLabel(m.month, true)}
          </text>
        ))}
        <path d={d} fill="none" stroke="var(--color-accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} stroke="var(--color-muted)" strokeOpacity={0.4} />}
        {vals.map((v, i) => (
          <circle key={i} cx={x(i)} cy={y(v)} r={hover === i ? 5 : months.length <= 24 ? 3 : 0}
            fill="var(--color-accent)" stroke="var(--color-card)" strokeWidth={2} />
        ))}
        {months.map((m, i) => (
          <rect key={m.month} x={x(i) - Math.max(step, 24) / 2} y={T} width={Math.max(step, 24)} height={H - T - B} fill="transparent"
            onMouseEnter={() => setHover(i)} />
        ))}
      </svg>
      {h && (
        <div className="pointer-events-none absolute top-0 rounded-xl border border-line bg-card px-3 py-2 text-xs shadow-sm"
          style={{ left: `${(x(hover!) / W) * 100}%`, transform: hover! > months.length / 2 ? 'translateX(-105%)' : 'translateX(5%)' }}>
          <p className="font-medium">{monthLabel(h.month)}</p>
          <p className="tabular text-muted">Revenue {formatMoney(h.inn)} · Expenses {formatMoney(h.out)}</p>
          <p className="tabular">Month <span className={netTone(h.net)}>{signed(h.net)}</span> · Running <span className={netTone(h.running)}>{signed(h.running)}</span></p>
        </div>
      )}
    </div>
  )
}
