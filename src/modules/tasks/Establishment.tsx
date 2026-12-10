import { useState } from 'react'
import { Link } from 'react-router-dom'
import { formatDate } from '../../lib/dates'
import { Badge, Card } from '../../ui/kit'
import type { LegalEntity } from '../entities/types'
import { categoryLabels, progress, useTasks, useTemplates, type Task } from './api'
import { ProgressBar } from './Tasks'

import { isPreLaunch } from '../entities/types'

const open = (t: Task) => t.is_readiness && t.status !== 'done' && t.status !== 'not_applicable'
const order = (a: Task, b: Task) =>
  Number(b.status === 'blocked') - Number(a.status === 'blocked') ||
  Number(b.status === 'in_progress') - Number(a.status === 'in_progress') || a.sort_order - b.sort_order

function useOutstanding(entity: LegalEntity, all: Task[]) {
  const templates = useTemplates()
  const later = new Set((templates.data ?? []).filter((t) => t.only_when_formed).map((t) => t.code))
  const formed = entity.formation_status === 'formed'
  const items = all.filter((t) => t.entity_id === entity.id)
  const outstanding = items.filter(open).sort(order)
  const isLater = (t: Task) => !formed && !!t.template_code && later.has(t.template_code)
  return { p: progress(items), now: outstanding.filter((t) => !isLater(t)), later: outstanding.filter(isLater) }
}

function StepList({ tasks, entityId }: { tasks: Task[]; entityId: string }) {
  return (
    <ul className="divide-y divide-line text-sm">
      {tasks.map((t) => (
        <li key={t.id} className="flex items-start justify-between gap-4 py-2">
          <div>
            <Link to={`/b/${entityId}/blockers`} className="hover:text-accent">{t.title}</Link>
            {t.status === 'blocked' && t.blocked_reason && <p className="text-xs text-problem">{t.blocked_reason}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {t.due_date && <span className="tabular text-xs text-muted">due {formatDate(t.due_date)}</span>}
            {t.status === 'blocked' ? <Badge tone="problem">Blocked</Badge> : t.status === 'in_progress' ? <Badge tone="accent">In progress</Badge>
              : <span className="text-xs text-muted">{categoryLabels[t.category] ?? t.category}</span>}
          </div>
        </li>
      ))}
    </ul>
  )
}

function Steps({ entity, all }: { entity: LegalEntity; all: Task[] }) {
  const { now, later } = useOutstanding(entity, all)
  if (now.length + later.length === 0) return <p className="text-sm text-good">Every setup step is done. Set the stage to Launched when you go live.</p>
  return (
    <>
      {now.length > 0 && <StepList tasks={now} entityId={entity.id} />}
      {later.length > 0 && (
        <>
          <p className="mt-4 mb-1 text-xs font-medium uppercase tracking-wide text-muted">After the business is formed</p>
          <StepList tasks={later} entityId={entity.id} />
        </>
      )}
    </>
  )
}

/** A business's Overview, before launch. */
export function EstablishmentCard({ entity }: { entity: LegalEntity }) {
  const tasks = useTasks(entity.id)
  const { p } = useOutstanding(entity, tasks.data ?? [])
  return (
    <Card title="Steps to get established" actions={<Link className="text-sm text-accent" to="blockers">Full checklist</Link>}>
      <ProgressBar done={p.done} total={p.total} />
      <div className="mt-4">{tasks.isLoading ? <p className="text-sm text-muted">Loading…</p> : <Steps entity={entity} all={tasks.data ?? []} />}</div>
    </Card>
  )
}

/** The portfolio Dashboard: one collapsible section per business not yet launched. */
export function EstablishmentOverview({ entities }: { entities: LegalEntity[] }) {
  const tasks = useTasks()
  const pre = entities.filter(isPreLaunch)
  if (pre.length === 0) return null
  return (
    <section className="mt-10">
      <h2 className="mb-1 text-lg font-semibold">Getting established</h2>
      <p className="mb-4 text-sm text-muted">Setup steps still open for businesses that have not launched yet.</p>
      <div className="space-y-3">
        {pre.map((e) => <EstablishmentRow key={e.id} entity={e} all={tasks.data ?? []} />)}
      </div>
    </section>
  )
}

function EstablishmentRow({ entity, all }: { entity: LegalEntity; all: Task[] }) {
  const [expanded, setExpanded] = useState(false)
  const { p, now, later } = useOutstanding(entity, all)
  const left = now.length + later.length
  const next = now[0] ?? later[0]
  return (
    <div className="rounded-2xl border border-line bg-card shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
      <button className="flex w-full items-center gap-4 px-5 py-4 text-left" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <span className={`text-muted transition-transform ${expanded ? 'rotate-90' : ''}`}>›</span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{entity.legal_name}</span>
          <span className="block truncate text-sm text-muted">
            {left === 0 ? 'All setup steps done' : `${left} step${left === 1 ? '' : 's'} left${next ? ` · ${next.status === 'blocked' ? 'Blocked' : 'Next'}: ${next.title}` : ''}`}
          </span>
        </span>
        <span className="w-48 shrink-0"><ProgressBar done={p.done} total={p.total} /></span>
      </button>
      {expanded && <div className="border-t border-line px-5 py-4"><Steps entity={entity} all={all} /></div>}
    </div>
  )
}
