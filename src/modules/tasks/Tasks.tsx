import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { formatDate, today } from '../../lib/dates'
import { Badge, Button, Card, Dialog, ErrorNote, Field, Input, PageHeader, Select, TextArea } from '../../ui/kit'
import { useEntities, useEntity } from '../entities/api'
import { categoryLabels, progress, statuses, useAddTask, useDeleteTask, useTasks, useTemplates, useUpdateTask, type Task, type TaskStatus } from './api'

const statusTone = { not_started: 'neutral', in_progress: 'accent', blocked: 'problem', done: 'good', not_applicable: 'neutral' } as const

export function ProgressBar({ done, total }: { done: number; total: number }) {
  const pct = total === 0 ? 0 : Math.round((done * 100) / total)
  return (
    <div className="flex items-center gap-3">
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-stone-100">
        <div className="h-full rounded-full bg-good transition-all" style={{ width: `${pct}%` }} />
      </div>
      <span className="tabular text-sm text-muted">{done} of {total}</span>
    </div>
  )
}

export function Tasks() {
  const { businessId } = useParams()
  return businessId ? <BusinessTasks entityId={businessId} /> : <PortfolioTasks />
}

function BusinessTasks({ entityId }: { entityId: string }) {
  const tasks = useTasks(entityId)
  const entity = useEntity(entityId)
  const templates = useTemplates()
  const [adding, setAdding] = useState(false)
  const all = tasks.data ?? []
  const p = progress(all)
  const formed = entity.data?.formation_status === 'formed'
  const laterCodes = new Set((templates.data ?? []).filter((t) => t.only_when_formed).map((t) => t.code))
  const readiness = all.filter((t) => t.is_readiness)
  const now = readiness.filter((t) => formed || !t.template_code || !laterCodes.has(t.template_code))
  const later = readiness.filter((t) => !formed && t.template_code && laterCodes.has(t.template_code))
  const own = all.filter((t) => !t.is_readiness)
  const groups = [...new Set(now.map((t) => t.category))]

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Tasks and blockers" subtitle="The readiness checklist for this business, plus your own tasks."
        actions={<Button onClick={() => setAdding(true)}>Add task</Button>} />
      <Card title="Readiness">
        <ProgressBar done={p.done} total={p.total} />
        <p className="mt-2 text-xs text-muted">Some items check themselves off when you add the account, ID number or document.</p>
      </Card>
      <div className="mt-6 space-y-6">
        {groups.map((g) => (
          <Card key={g} title={categoryLabels[g] ?? g}>
            <TaskList tasks={now.filter((t) => t.category === g)} />
          </Card>
        ))}
        {later.length > 0 && (
          <Card title="After the business is formed">
            <TaskList tasks={later} />
          </Card>
        )}
        <Card title="Your tasks">
          {own.length === 0 ? <p className="text-sm text-muted">No tasks of your own yet.</p> : <TaskList tasks={own} />}
        </Card>
      </div>
      {adding && <AddTask entityId={entityId} onClose={() => setAdding(false)} />}
    </div>
  )
}

function TaskList({ tasks }: { tasks: Task[] }) {
  const [editing, setEditing] = useState<Task | null>(null)
  const update = useUpdateTask()
  const now = today()
  return (
    <>
      <ul className="divide-y divide-line">
        {tasks.map((t) => (
          <li key={t.id} className="flex items-start gap-3 py-3">
            <input type="checkbox" aria-label={`Mark ${t.title} done`} className="mt-1 h-4 w-4 accent-[var(--color-good)]"
              checked={t.status === 'done'} disabled={update.isPending}
              onChange={(e) => update.mutate({ id: t.id, status: e.target.checked ? 'done' : 'not_started', blocked_reason: null })} />
            <div className="min-w-0 flex-1">
              <button className={`text-left ${t.status === 'done' || t.status === 'not_applicable' ? 'text-muted line-through' : 'font-medium'}`}
                onClick={() => setEditing(t)}>{t.title}</button>
              {t.description && t.status !== 'done' && <p className="text-sm text-muted">{t.description}</p>}
              {t.status === 'blocked' && <p className="text-sm text-problem">Blocked: {t.blocked_reason}</p>}
              {t.completed_automatically && t.status === 'done' && <p className="text-xs text-muted">Checked off automatically</p>}
            </div>
            {t.due_date && t.status !== 'done' && (
              <span className={`whitespace-nowrap text-sm ${t.due_date < now ? 'text-problem font-medium' : 'text-muted'}`}>{formatDate(t.due_date)}</span>
            )}
            {t.status !== 'not_started' && t.status !== 'done' && <Badge tone={statusTone[t.status]}>{statuses.find(([k]) => k === t.status)?.[1]}</Badge>}
          </li>
        ))}
      </ul>
      <ErrorNote error={update.error} />
      {editing && <EditTask task={editing} onClose={() => setEditing(null)} />}
    </>
  )
}

function EditTask({ task, onClose }: { task: Task; onClose: () => void }) {
  const update = useUpdateTask()
  const remove = useDeleteTask()
  const [f, setF] = useState({ status: task.status, blocked_reason: task.blocked_reason ?? '', due_date: task.due_date ?? '',
    priority: task.priority, title: task.title, description: task.description ?? '' })

  async function submit(e: FormEvent) {
    e.preventDefault()
    await update.mutateAsync({
      id: task.id, status: f.status, blocked_reason: f.status === 'blocked' ? f.blocked_reason.trim() : null,
      due_date: f.due_date || null, priority: f.priority,
      ...(task.is_readiness ? {} : { title: f.title.trim(), description: f.description.trim() || null }),
    })
    onClose()
  }

  return (
    <Dialog open title={task.is_readiness ? task.title : 'Edit task'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {!task.is_readiness && <>
          <Field label="Task"><Input required value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
          <Field label="Details"><TextArea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        </>}
        {task.is_readiness && task.description && <p className="text-sm text-muted">{task.description}</p>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Status"><Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as TaskStatus })} options={statuses} /></Field>
          <Field label="Due"><Input type="date" value={f.due_date} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></Field>
        </div>
        {f.status === 'blocked' && (
          <Field label="What's blocking it?"><Input required value={f.blocked_reason} onChange={(e) => setF({ ...f, blocked_reason: e.target.value })} /></Field>
        )}
        <Field label="Priority">
          <Select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value as Task['priority'] })}
            options={[['low', 'Low'], ['normal', 'Normal'], ['high', 'High']]} />
        </Field>
        <ErrorNote error={update.error ?? remove.error} />
        <div className="flex justify-between">
          {!task.is_readiness ? (
            <Button type="button" variant="quiet" onClick={async () => { if (confirm('Delete this task?')) { await remove.mutateAsync(task.id); onClose() } }}>Delete</Button>
          ) : <span />}
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={update.isPending}>Save</Button>
          </div>
        </div>
      </form>
    </Dialog>
  )
}

function AddTask({ entityId, onClose }: { entityId?: string; onClose: () => void }) {
  const entities = useEntities()
  const add = useAddTask()
  const [f, setF] = useState({ entity: entityId ?? '', title: '', description: '', due_date: '', priority: 'normal' })

  async function submit(e: FormEvent) {
    e.preventDefault()
    await add.mutateAsync({ entity_id: f.entity, title: f.title.trim(), description: f.description.trim() || null,
      due_date: f.due_date || null, priority: f.priority, sort_order: 1000 })
    onClose()
  }

  return (
    <Dialog open title="Add task" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {!entityId && (
          <Field label="Business">
            <Select required value={f.entity} onChange={(e) => setF({ ...f, entity: e.target.value })}
              options={[['', 'Choose business'], ...(entities.data ?? []).map((x) => [x.id, x.legal_name] as const)]} />
          </Field>
        )}
        <Field label="Task"><Input required autoFocus value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Details"><TextArea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Due"><Input type="date" value={f.due_date} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></Field>
          <Field label="Priority"><Select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}
            options={[['low', 'Low'], ['normal', 'Normal'], ['high', 'High']]} /></Field>
        </div>
        <ErrorNote error={add.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={add.isPending}>Add</Button>
        </div>
      </form>
    </Dialog>
  )
}

function PortfolioTasks() {
  const tasks = useTasks()
  const entities = useEntities()
  const [adding, setAdding] = useState(false)
  const all = tasks.data ?? []
  const open = all.filter((t) => t.status === 'blocked' || (t.status !== 'done' && t.status !== 'not_applicable' && (t.due_date || !t.is_readiness)))
    .sort((a, b) => (a.status === 'blocked' ? -1 : 0) - (b.status === 'blocked' ? -1 : 0) || (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999'))
  const ename = (id: string) => entities.data?.find((e) => e.id === id)?.legal_name ?? ''

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Tasks and blockers" subtitle="Readiness across your businesses, and what needs attention."
        actions={<Button onClick={() => setAdding(true)}>Add task</Button>} />
      <div className="grid gap-4 md:grid-cols-2">
        {(entities.data ?? []).map((e) => {
          const p = progress(all.filter((t) => t.entity_id === e.id))
          return (
            <Card key={e.id} title={e.legal_name} actions={<Link className="text-sm text-accent" to={`/b/${e.id}/blockers`}>Checklist</Link>}>
              <ProgressBar done={p.done} total={p.total} />
              {p.blocked > 0 && <p className="mt-2 text-sm text-problem">{p.blocked} blocked</p>}
            </Card>
          )
        })}
      </div>
      <div className="mt-6">
        <Card title="Blocked, due or added by you">
          {open.length === 0 ? <p className="text-sm text-muted">Nothing blocked or due.</p> : (
            <ul className="divide-y divide-line text-sm">
              {open.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-3 py-2.5">
                  <span><Link className="font-medium hover:text-accent" to={`/b/${t.entity_id}/blockers`}>{t.title}</Link>
                    <span className="text-muted"> · {ename(t.entity_id)}</span>
                    {t.status === 'blocked' && <span className="block text-problem">Blocked: {t.blocked_reason}</span>}</span>
                  {t.due_date && <span className="whitespace-nowrap text-muted">{formatDate(t.due_date)}</span>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {adding && <AddTask onClose={() => setAdding(false)} />}
    </div>
  )
}
