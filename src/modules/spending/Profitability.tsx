import { useState } from 'react'
import { Link } from 'react-router-dom'
import { formatMoney } from '../../lib/money'
import { today } from '../../lib/dates'
import { Badge, Td } from '../../ui/kit'
import { stageLabel, type LegalEntity } from '../entities/types'
import { useCashFlowMonthly } from './api'
import { standing, yearsWithActivity, type Standing } from './profitability'

const monthLabel = (m: string) =>
  new Date(`${m}-15T00:00:00`).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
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
  const notNegative = per.filter(({ s }) => hasActivity(s) && s.net >= 0n).length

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
        <Mini label="Not negative" value={`${notNegative} of ${entities.length}`} />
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
        withdrawals. Transfers and owner contributions or draws never count.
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

const hasActivity = (s: Standing) => s.inn !== 0n || s.out !== 0n

/** The one signal that matters: is the business's net negative or not. */
function NetStatus({ s }: { s: Standing }) {
  if (!hasActivity(s)) return <span className="text-xs text-muted">No activity yet</span>
  return s.net < 0n ? <Badge tone="attention">Negative</Badge> : <Badge tone="good">Not negative</Badge>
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
            <span className="block truncate text-sm text-muted">{stageLabel(entity.stage)}</span>
          </span>
        </span>
        <Figure label="Revenue" value={formatMoney(s.inn)} />
        <Figure label="Expenses" value={formatMoney(s.out)} />
        <Figure label="Net" value={signed(s.net)} tone={netTone(s.net)} />
        <span className="w-28 shrink-0 text-right"><NetStatus s={s} /></span>
      </button>
      {open && (
        <div className="border-t border-line px-5 py-4">
          <p className="mb-2 text-sm font-medium">{lifetime ? 'By month, since the start' : 'By month, for the year'}</p>
          <div>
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
