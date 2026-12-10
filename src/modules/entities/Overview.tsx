import { Link, useParams } from 'react-router-dom'
import { Card } from '../../ui/kit'
import { formatDate, today } from '../../lib/dates'
import { formatMoney } from '../../lib/money'
import { useExpenses } from '../spending/api'
import { progress, useTasks } from '../tasks/api'
import { ProgressBar } from '../tasks/Tasks'
import { EstablishmentCard } from '../tasks/Establishment'
import { useEntity, useEntityTypes, useOwnership, useParties, useRegistrations } from './api'
import { formationLabel, isPreLaunch, labelOf, registrationKinds } from './types'

export function Overview() {
  const { businessId = '' } = useParams()
  const entity = useEntity(businessId)
  const types = useEntityTypes()
  const regs = useRegistrations(businessId)
  const ownership = useOwnership(businessId)
  const parties = useParties()
  const expenses = useExpenses(businessId)
  const tasks = useTasks(businessId)
  const e = entity.data
  if (!e) return <p className="text-muted">Loading…</p>

  const now = today()
  const upcoming = (regs.data ?? [])
    .map((r) => ({ r, d: r.due_date ?? r.renewal_date }))
    .filter((x) => x.d && x.d >= now)
    .sort((a, b) => a.d!.localeCompare(b.d!))
    .slice(0, 5)
  const owners = (ownership.data ?? []).filter((o) => o.effective_from <= now && (!o.effective_to || o.effective_to > now))
  const ownerText = owners.map((o) => parties.data?.find((p) => p.id === o.owner_party_id)?.display_name).filter(Boolean).join(', ')
  const month = now.slice(0, 7)
  const monthSpend = (expenses.data ?? []).filter((x) => x.entry_date.startsWith(month)).reduce((t, x) => t + BigInt(x.amount_minor), 0n)

  return (
    <div className="mx-auto max-w-6xl">
      <p className="mb-6 flex flex-wrap items-center gap-2 text-sm text-muted">
        <span>{formationLabel(e.formation_status)}</span>
        {e.entity_type_id && <span>· {types.data?.find((t) => t.id === e.entity_type_id)?.name}</span>}
        {e.formation_jurisdiction && <span>· {e.formation_jurisdiction}</span>}
        {ownerText && <span>· Owned by {ownerText}</span>}
      </p>
      {isPreLaunch(e) && <div className="mb-6"><EstablishmentCard entity={e} /></div>}
      <div className="grid gap-6 md:grid-cols-2">
        <Card title="Upcoming obligations" actions={<Link className="text-sm text-accent" to="company#filings">All filings</Link>}>
          {upcoming.length === 0 ? <p className="text-sm text-muted">Nothing due.</p> : (
            <ul className="divide-y divide-line text-sm">
              {upcoming.map(({ r, d }) => (
                <li key={r.id} className="flex justify-between py-2">
                  <span>{r.jurisdiction} · {r.name || labelOf(registrationKinds, r.kind)}</span>
                  <span className="tabular text-muted">{formatDate(d)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Spending this month" actions={<Link className="text-sm text-accent" to="expenses">All expenses</Link>}>
          <p className="tabular text-2xl font-semibold">{formatMoney(monthSpend)}</p>
          <p className="mt-1 text-sm text-muted">No revenue yet is normal at this stage.</p>
        </Card>
        {!isPreLaunch(e) && <Card title="Readiness" actions={<Link className="text-sm text-accent" to="blockers">Checklist</Link>}>
          {(() => {
            const p = progress(tasks.data ?? [])
            const next = (tasks.data ?? []).filter((t) => t.is_readiness && (t.status === 'not_started' || t.status === 'in_progress' || t.status === 'blocked')).slice(0, 3)
            return <>
              <ProgressBar done={p.done} total={p.total} />
              {next.length > 0 && <ul className="mt-3 space-y-1 text-sm">
                {next.map((t) => <li key={t.id} className={t.status === 'blocked' ? 'text-problem' : 'text-muted'}>{t.status === 'blocked' ? 'Blocked: ' : 'Next: '}{t.title}</li>)}
              </ul>}
            </>
          })()}
        </Card>}
      </div>
    </div>
  )
}
