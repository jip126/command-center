import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { formatDate, today } from '../../lib/dates'
import { formatMoney } from '../../lib/money'
import { Badge, Button, Card, ErrorNote, Input, PageHeader, Select, Table, Td } from '../../ui/kit'
import { latestPath, openFile } from '../documents/api'
import { useEntities } from '../entities/api'
import { useExpenses } from './api'
import { EditExpense } from './EditExpense'
import { EarlyExpenses } from './EarlyExpenses'
import {
  dateBounds, defaultView, filterExpenses, groupExpenses, parseView, shareOf,
  type ExpenseViewSettings, type LoggedExpense,
} from './expenseView'
import { QuickExpense } from './QuickExpense'
import { useCodbTransactions } from './sharedBills'

const STORE = 'cc.expenses.view'
const count = (n: number) => `${n} expense${n === 1 ? '' : 's'}`
const paidByLabel: Record<string, string> = { entity_account: 'Business account', owner_personal: 'You personally', other_entity: 'Related business' }
const ranges = [
  ['this_month', 'This month'], ['last_month', 'Last month'], ['this_year', 'This year'], ['last_year', 'Last year'],
  ['all', 'All time'], ['custom', 'Pick dates…'],
] as const
const columnLabels: [keyof ExpenseViewSettings['columns'], string][] = [
  ['businesses', 'Business'], ['category', 'Category'], ['paidBy', 'Paid by'], ['receipt', 'Receipt'],
]

function useSavedView() {
  const [v, setV] = useState<ExpenseViewSettings>(() => parseView(localStorage.getItem(STORE)))
  useEffect(() => { localStorage.setItem(STORE, JSON.stringify(v)) }, [v])
  return [v, (p: Partial<ExpenseViewSettings>) => setV((x) => ({ ...x, ...p })), () => setV(defaultView)] as const
}

/** Every logged expense: what belongs to one business, and what is shared across them. */
export function AllExpenses() {
  const lines = useExpenses()
  const codb = useCodbTransactions()
  const entities = useEntities()
  const [v, set, reset] = useSavedView()
  const [search, setSearch] = useState('')
  const [customizing, setCustomizing] = useState(false)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [editing, setEditing] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)

  const all = useMemo(() => groupExpenses(lines.data ?? [], codb.data), [lines.data, codb.data])
  const shown = filterExpenses(all, v, today(), search)
  const hidden = new Set(v.hiddenBusinesses)
  const businesses = (entities.data ?? []).filter((e) => !hidden.has(e.id))
  const name = (id: string) => entities.data?.find((e) => e.id === id)?.legal_name ?? ''
  // Totals count only the parts that belong to the businesses shown.
  const visiblePart = (e: LoggedExpense) => e.lines.filter((l) => !hidden.has(l.entity_id)).reduce((s, l) => s + BigInt(l.amount_minor), 0n)
  const total = (list: LoggedExpense[]) => list.reduce((s, e) => s + visiblePart(e), 0n)
  const single = shown.filter((e) => !e.shared)
  const shared = shown.filter((e) => e.shared)
  const codbList = shown.filter((e) => e.kind === 'codb')
  const oneOff = shown.filter((e) => e.kind === 'one_off')
  const voidedCount = filterExpenses(all, { ...v, showVoided: true }, today(), search).filter((e) => e.voided).length

  const categories = [...new Map(all.flatMap((e) => e.lines.map((l) => [l.account_code, l.account_name] as const))).entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
  const [from, to] = dateBounds(v, today())
  const period = v.range === 'all' ? 'all time' : v.range === 'custom' ? [from && formatDate(from), to && formatDate(to)].filter(Boolean).join(' to ') || 'all time'
    : ranges.find((r) => r[0] === v.range)?.[1].toLowerCase()

  const sectionKeys = [...(v.scope !== 'single' ? ['shared'] : []), ...(v.scope !== 'shared' ? businesses.map((b) => b.id) : [])]
  const allOpen = sectionKeys.length > 0 && sectionKeys.every((k) => open.has(k))
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n })

  return (
    <div className="mx-auto max-w-6xl">
      <div className="pr-20"><PageHeader title="Expenses"
        subtitle="Everything logged, by business, plus the costs shared across businesses. Choose what shows below; your choices are remembered."
        actions={<Button onClick={() => setAdding(true)}>Add expense</Button>} /></div>
      <EarlyExpenses onEdit={setEditing} />

      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <Stat label={`Total, ${period}`} value={formatMoney(total(shown))}
          hint={`${formatMoney(total(single))} one business · ${formatMoney(total(shared))} shared`} />
        <Stat label="Recurring CODB" value={formatMoney(total(codbList))} hint={`${count(codbList.length)} · rent, phone, internet and other bills`} />
        <Stat label="One-off" value={formatMoney(total(oneOff))} hint={count(oneOff.length)} />
      </div>

      <div className="mb-4 rounded-2xl border border-line bg-card p-4">
        <div className="flex flex-wrap items-end gap-3">
          <Segmented label="Show" value={v.scope} onChange={(scope) => set({ scope })}
            options={[['all', 'All'], ['single', 'One business'], ['shared', 'Shared']]} />
          <Segmented label="Type" value={v.kind} onChange={(kind) => set({ kind })}
            options={[['all', 'All'], ['codb', 'Recurring CODB'], ['one_off', 'One-off']]} />
          <Labeled label="Dates">
            <Select className="w-36" value={v.range} onChange={(e) => set({ range: e.target.value as ExpenseViewSettings['range'] })} options={ranges} />
          </Labeled>
          {v.range === 'custom' && <>
            <Labeled label="From"><Input type="date" className="w-40" value={v.from} onChange={(e) => set({ from: e.target.value })} /></Labeled>
            <Labeled label="To"><Input type="date" className="w-40" value={v.to} onChange={(e) => set({ to: e.target.value })} /></Labeled>
          </>}
          <Labeled label="Category">
            <Select className="w-44" value={v.category} onChange={(e) => set({ category: e.target.value })}
              options={[['', 'All categories'], ...categories.map(([c, n]) => [c, n] as const)]} />
          </Labeled>
          <Labeled label="Paid by">
            <Select className="w-40" value={v.paidBy} onChange={(e) => set({ paidBy: e.target.value })}
              options={[['', 'Anyone'], ...Object.entries(paidByLabel)]} />
          </Labeled>
          <Labeled label="Search">
            <Input className="w-40" placeholder="Vendor or note" value={search} onChange={(e) => setSearch(e.target.value)} />
          </Labeled>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-3">
          <Segmented value={v.layout} onChange={(layout) => set({ layout })} options={[['sections', 'By business'], ['list', 'One list']]} />
          {v.layout === 'sections' && sectionKeys.length > 0 && (
            <button type="button" className="text-sm text-muted hover:text-ink" onClick={() => setOpen(allOpen ? new Set() : new Set(sectionKeys))}>
              {allOpen ? 'Collapse all' : 'Expand all'}
            </button>
          )}
          <span className="flex-1" />
          {hidden.size > 0 && <span className="text-sm text-muted">{hidden.size} business{hidden.size === 1 ? '' : 'es'} hidden</span>}
          <Button variant="secondary" aria-expanded={customizing} onClick={() => setCustomizing(!customizing)}>
            {customizing ? 'Done' : 'Customize view'}
          </Button>
        </div>
        {customizing && <Customize v={v} set={set} reset={() => { reset(); setSearch('') }} />}
      </div>

      {lines.isLoading ? <p className="text-muted">Loading…</p> : lines.error ? <ErrorNote error={lines.error} /> : v.layout === 'list' ? (
        <Card>
          <ExpenseTable list={shown} v={v} name={name} hidden={hidden} onEdit={setEditing}
            empty={all.length ? 'Nothing matches what is selected. Try a wider date range or Customize view.' : 'No expenses logged yet.'} />
        </Card>
      ) : (
        <div className="space-y-3">
          {v.scope !== 'single' && (
            <Section title="Shared across businesses" open={open.has('shared')} onToggle={() => toggle('shared')}
              summary={`${count(shared.length)} · ${formatMoney(total(shared))}`}
              note={<>Split across businesses, including shared card purchases under <Link className="text-accent" to="/pattin-holdings">Pattin Holdings</Link> and
                monthly bills under <Link className="text-accent" to="/codb">CODB</Link>.</>}>
              <ExpenseTable list={shared} v={v} name={name} hidden={hidden} onEdit={setEditing} empty="No shared expenses in this period." />
            </Section>
          )}
          {v.scope !== 'shared' && businesses.map((b) => {
            const own = single.filter((e) => e.entityIds[0] === b.id)
            const shares = shared.filter((e) => e.entityIds.includes(b.id))
            const shareTotal = shares.reduce((s, e) => s + shareOf(e, b.id), 0n)
            const list = v.includeShares ? [...own, ...shares].sort((x, y) => y.date.localeCompare(x.date)) : own
            return (
              <Section key={b.id} title={b.legal_name} open={open.has(b.id)} onToggle={() => toggle(b.id)}
                summary={`${count(own.length)} · ${formatMoney(total(own))}`}
                extra={shareTotal > 0n ? `+ ${formatMoney(shareTotal)} share of shared` : undefined}
                note={<Link className="text-accent" to={`/b/${b.id}/cash-flow`}>Open {b.legal_name}'s Cash Flow</Link>}>
                <ExpenseTable list={list} v={{ ...v, columns: { ...v.columns, businesses: false } }}
                  name={name} hidden={hidden} forEntity={b.id} onEdit={setEditing}
                  empty={shares.length && !v.includeShares ? 'Only shared expenses in this period. Turn on "List each business\'s share" in Customize view to see them here.' : 'Nothing logged for this business in this period.'} />
                {v.includeShares && shares.length > 0 && (
                  <p className="mt-3 text-sm text-muted">Shared rows show this business's share. Total with shares: {formatMoney(total(own) + shareTotal)}.</p>
                )}
              </Section>
            )
          })}
        </div>
      )}
      {voidedCount > 0 && (
        <button type="button" className="mt-3 text-sm text-muted underline" onClick={() => set({ showVoided: !v.showVoided })}>
          {v.showVoided ? 'Hide changed and removed entries' : `Show ${voidedCount} changed or removed ${voidedCount === 1 ? 'entry' : 'entries'} (they cancel out)`}
        </button>
      )}
      {editing && <EditExpense detailId={editing} onClose={() => setEditing(null)} />}
      {adding && <QuickExpense onClose={() => setAdding(false)} />}
    </div>
  )
}

function Customize({ v, set, reset }: { v: ExpenseViewSettings; set: (p: Partial<ExpenseViewSettings>) => void; reset: () => void }) {
  const entities = useEntities()
  const hidden = new Set(v.hiddenBusinesses)
  const flip = (id: string) => set({ hiddenBusinesses: hidden.has(id) ? v.hiddenBusinesses.filter((x) => x !== id) : [...v.hiddenBusinesses, id] })
  return (
    <div className="mt-4 grid gap-6 border-t border-line pt-4 text-sm sm:grid-cols-3">
      <fieldset>
        <legend className="mb-2 font-medium">Businesses</legend>
        <div className="mb-2 flex gap-3 text-xs">
          <button type="button" className="text-accent" onClick={() => set({ hiddenBusinesses: [] })}>All</button>
          <button type="button" className="text-accent" onClick={() => set({ hiddenBusinesses: (entities.data ?? []).map((e) => e.id) })}>None</button>
        </div>
        <div className="max-h-56 space-y-1.5 overflow-y-auto">
          {(entities.data ?? []).map((e) => (
            <Check key={e.id} checked={!hidden.has(e.id)} onChange={() => flip(e.id)}>{e.legal_name}</Check>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-2 font-medium">Columns</legend>
        <div className="space-y-1.5">
          <Check checked disabled>Date, vendor and amount</Check>
          {columnLabels.map(([k, label]) => (
            <Check key={k} checked={v.columns[k]} onChange={() => set({ columns: { ...v.columns, [k]: !v.columns[k] } })}>{label}</Check>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-2 font-medium">Options</legend>
        <div className="space-y-1.5">
          <Check checked={v.includeShares} onChange={() => set({ includeShares: !v.includeShares })}>
            List each business's share of shared expenses in its section
          </Check>
          <Check checked={v.groupByKind} onChange={() => set({ groupByKind: !v.groupByKind })}>
            Split each list into Recurring CODB and One-off
          </Check>
          <Check checked={v.showVoided} onChange={() => set({ showVoided: !v.showVoided })}>Show changed and removed entries</Check>
        </div>
        <button type="button" className="mt-4 text-accent" onClick={reset}>Reset to the standard view</button>
      </fieldset>
    </div>
  )
}

function ExpenseTable({ list, v, name, hidden, forEntity, onEdit, empty }: {
  list: LoggedExpense[]; v: ExpenseViewSettings; name: (id: string) => string; hidden: Set<string>
  forEntity?: string; onEdit: (id: string) => void; empty: string
}) {
  const c = v.columns
  const [openRow, setOpenRow] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  async function viewReceipt(doc: string) {
    setError(null)
    try { const r = await latestPath(doc); if (r) await openFile(r.storage_path, r.file_name) } catch (e) { setError(e) }
  }
  const amountOf = (e: LoggedExpense) => forEntity ? shareOf(e, forEntity)
    : e.lines.filter((l) => !hidden.has(l.entity_id)).reduce((s, l) => s + BigInt(l.amount_minor), 0n)
  const head = ['Date', 'Vendor', ...(c.businesses ? ['Business'] : []), ...(c.category ? ['Category'] : []),
    ...(c.paidBy ? ['Paid by'] : []), ...(c.receipt ? ['Receipt'] : []), 'Amount']
  return (
    <>
      <Table head={head} empty={list.length === 0 ? empty : undefined}>
        {groups(list, v).map(([label, rows]) => [
          label && (
            <tr key={`h-${label}`} className="bg-page">
              <td colSpan={head.length} className="px-3 pb-1.5 pt-4 text-xs font-semibold uppercase tracking-wide text-muted">
                <span className="flex justify-between gap-4"><span>{label} · {count(rows.length)}</span>
                  <span className="tabular">{formatMoney(rows.reduce((s, e) => s + amountOf(e), 0n))}</span></span>
              </td>
            </tr>
          ),
          ...rows.map((e) => {
          const isOpen = openRow === e.key
          const amount = amountOf(e)
          const receipt = e.lines.find((l) => l.receipt_document_id)?.receipt_document_id
          const perBusiness = e.entityIds.map((id) => [id, shareOf(e, id)] as const)
          return [
            <tr key={e.key} title={e.editId ? 'Open to edit' : undefined}
              className={e.editId ? 'cursor-pointer hover:bg-stone-50' : ''}
              onClick={(ev) => { if (e.editId && !(ev.target as HTMLElement).closest('button,a')) onEdit(e.editId) }}>
              <Td className="whitespace-nowrap">{formatDate(e.date)}</Td>
              <Td>
                {e.vendor || '—'}
                {e.voided && <span className="ml-2"><Badge>{e.total < 0n ? 'Reversal' : 'Changed or removed'}</Badge></span>}
                {forEntity && e.shared && <span className="ml-2"><Badge tone="accent">Shared</Badge></span>}
                {e.kind === 'codb' && !(v.groupByKind && v.kind === 'all') && <span className="ml-2"><Badge tone="good">CODB</Badge></span>}
                {e.codbBill && e.codbBill !== e.vendor && <span className="block text-xs text-muted">{e.codbBill} bill</span>}
              </Td>
              {c.businesses && (
                <Td>
                  {e.shared ? (
                    <button type="button" className="text-left text-accent hover:underline" aria-expanded={isOpen}
                      onClick={() => setOpenRow(isOpen ? null : e.key)}>
                      Shared · {e.entityIds.length} businesses {isOpen ? '▴' : '▾'}
                    </button>
                  ) : name(e.entityIds[0])}
                </Td>
              )}
              {c.category && <Td>{e.categories.length > 1 ? `${e.categories.length} categories` : e.categories[0]}</Td>}
              {c.paidBy && <Td className="text-muted">{e.paidBy ? paidByLabel[e.paidBy] : '—'}</Td>}
              {c.receipt && (
                <Td>{receipt ? <button type="button" className="text-accent hover:underline" onClick={() => void viewReceipt(receipt)}>View</button>
                  : <span className="text-muted">—</span>}</Td>
              )}
              <Td className="tabular whitespace-nowrap text-right">
                {formatMoney(amount)}
                {forEntity && e.shared && <span className="block text-xs text-muted">of {formatMoney(e.total)}</span>}
              </Td>
            </tr>,
            isOpen && (
              <tr key={`${e.key}-split`} className="bg-page">
                <td colSpan={head.length} className="px-4 py-3">
                  <ul className="max-w-md space-y-1 text-sm">
                    {perBusiness.map(([id, amt]) => (
                      <li key={id} className={`flex justify-between gap-4 ${hidden.has(id) ? 'text-muted' : ''}`}>
                        <Link className="hover:text-accent" to={`/b/${id}/cash-flow`}>{name(id)}{hidden.has(id) && ' (hidden)'}</Link>
                        <span className="tabular">{formatMoney(amt)}</span>
                      </li>
                    ))}
                  </ul>
                </td>
              </tr>
            ),
          ]
        })])}
      </Table>
      <ErrorNote error={error} />
    </>
  )
}

/** Rows split into Recurring CODB and One-off when asked; otherwise one unlabeled group. */
function groups(list: LoggedExpense[], v: ExpenseViewSettings): [string, LoggedExpense[]][] {
  if (!v.groupByKind || v.kind !== 'all') return [['', list]]
  return ([['Recurring CODB', list.filter((e) => e.kind === 'codb')], ['One-off', list.filter((e) => e.kind === 'one_off')]] as [string, LoggedExpense[]][])
    .filter(([, rows]) => rows.length > 0)
}

function Section({ title, summary, extra, note, open, onToggle, children }: {
  title: string; summary: string; extra?: string; note?: ReactNode; open: boolean; onToggle: () => void; children: ReactNode
}) {
  return (
    <section className="rounded-2xl border border-line bg-card shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
      <button type="button" aria-expanded={open} onClick={onToggle}
        className="flex w-full items-center gap-3 px-6 py-4 text-left hover:bg-stone-50 rounded-2xl">
        <span className="w-3 text-muted">{open ? '▾' : '▸'}</span>
        <span className="flex-1 font-semibold">{title}</span>
        {extra && <span className="text-sm text-muted">{extra}</span>}
        <span className="tabular text-sm">{summary}</span>
      </button>
      {open && (
        <div className="border-t border-line px-6 pb-6 pt-4">
          {note && <p className="mb-3 text-sm text-muted">{note}</p>}
          {children}
        </div>
      )}
    </section>
  )
}

function Segmented<T extends string>({ label, value, options, onChange }: {
  label?: string; value: T; options: [T, string][]; onChange: (v: T) => void
}) {
  const inner = (
    <div className="flex gap-1 rounded-xl bg-stone-100 p-1 text-sm">
      {options.map(([k, l]) => (
        <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)}
          className={`rounded-lg px-3 py-1.5 ${value === k ? 'bg-card font-medium shadow-sm' : 'text-muted hover:text-ink'}`}>{l}</button>
      ))}
    </div>
  )
  return label ? <div><span className="mb-1 block text-xs font-medium text-muted">{label}</span>{inner}</div> : inner
}

const Labeled = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="block"><span className="mb-1 block text-xs font-medium text-muted">{label}</span>{children}</label>
)

const Check = ({ checked, onChange, disabled, children }: { checked: boolean; onChange?: () => void; disabled?: boolean; children: ReactNode }) => (
  <label className={`flex items-start gap-2 ${disabled ? 'text-muted' : 'cursor-pointer'}`}>
    <input type="checkbox" className="mt-0.5 accent-[var(--color-accent)]" checked={checked} disabled={disabled} onChange={onChange ?? (() => {})} />
    <span>{children}</span>
  </label>
)

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-2xl border border-line bg-card p-5">
      <p className="text-sm text-muted">{label}</p>
      <p className="tabular mt-1 text-2xl font-semibold">{value}</p>
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  )
}
