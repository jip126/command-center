import { Fragment, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { formatDate, today } from '../../lib/dates'
import { formatMoney, parseMoney, sum, toDecimal, type Cents } from '../../lib/money'
import { Badge, Button, Card, Dialog, DialogFooter, ErrorNote, Field, Input, PageHeader, Select, Table, Td, TextArea } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { byBusinessName, existedOn } from '../entities/types'
import { openDocument, saveReceipt, MAX_BYTES } from '../documents/api'
import { isAutoPersonal, isPersonalChoice, payFromValue, personalChoices, resolvePayFrom, useFinancialAccounts } from './api'
import { ReceiptPicker } from './ReceiptPicker'
import { parseBill } from './bill'
import { useQueryClient } from '@tanstack/react-query'
import {
  billFrequencies, billKinds, monthlyOf, paymentLines, sharesOf, useBillPaymentHistory, useSaveSharedBill, usePaySharedBill,
  billBelongsElsewhere, billExpectedIn, billingSections, useSharedBillPayments, useSharedBills, useUpdateSharedBillPayment, useVoidSharedBillPayment, type SharedBill, type SharedBillPayment,
} from './sharedBills'

const statusLabel = { active: 'Active', paused: 'Paused', ended: 'Ended' } as const
const money = (cents: number | string | null | undefined) => (cents == null ? '' : formatMoney(BigInt(cents)))
const tryCents = (s: string): Cents | null => { try { const c = parseMoney(s); return c > 0n ? c : null } catch { return null } }

const ymd = (d: Date) => d.toLocaleDateString('en-CA')
/** First days of the last n months, oldest first, ending with this month (YYYY-MM-01). */
function lastMonths(n: number): string[] {
  const now = new Date()
  return Array.from({ length: n }, (_, i) => ymd(new Date(now.getFullYear(), now.getMonth() - (n - 1 - i), 1)))
}
/** Months shown on CODB: from the earliest month any item is tracked from (at least 6, at most 24), to this month. */
function codbMonths(bills: SharedBill[] | undefined): string[] {
  const earliest = (bills ?? []).filter((b) => b.status !== 'ended').map((b) => b.tracked_since).sort()[0]
  const all = lastMonths(24)
  const from = earliest ? all.findIndex((m) => m >= earliest) : -1
  return all.slice(Math.min(from < 0 ? 18 : from, 18))
}
/** Default "track from" month for a new item: March 2026 (Patrick is catching up from there), or 12 months back at most. */
const defaultTrackFrom = () => { const back = lastMonths(12)[0]; return (back > '2026-03-01' ? back : '2026-03-01').slice(0, 7) }
/** When a past bill was probably paid: its due date if that has passed, else today. */
const paidDateGuess = (due: string | null) => (due && due <= today() ? due : today())
const monthLabel = (m: string, withYear = false) =>
  new Date(`${m}T12:00:00`).toLocaleDateString('en-US', withYear ? { month: 'long', year: 'numeric' } : { month: 'short' })

type Need = { bill: SharedBill; month: string; kind: 'missing' | 'attach'; payments: SharedBillPayment[] }

const startMonth = (b: SharedBill) => b.tracked_since

/** The latest month a bill was logged for, to keep a quarterly bill in step when it has no due date. */
const latestPeriod = (b: SharedBill, payments: SharedBillPayment[]) =>
  payments.filter((p) => p.bill_id === b.id).map((p) => p.period_month).sort().pop() ?? null

/** Whether a month with no bill logged is flagged Missing: once it's over, for a month a bill is expected in. */
const isMissing = (b: SharedBill, m: string, thisMonth: string, payments: SharedBillPayment[]) =>
  b.status === 'active' && m < thisMonth && m >= startMonth(b) && billExpectedIn(b, m, latestPeriod(b, payments))

/** Months that need attention once they are over: no bill logged when one is expected, or logged without the bill attached. */
function codbNeeds(active: SharedBill[], payments: SharedBillPayment[], months: string[]): Need[] {
  const thisMonth = months[months.length - 1]
  return active.flatMap((b) => months.filter((m) => m < thisMonth).flatMap((m): Need[] => {
    const ps = payments.filter((p) => p.bill_id === b.id && p.period_month === m)
    if (ps.length) return !b.needs_bill || ps.every((p) => p.has_bill) ? [] : [{ bill: b, month: m, kind: 'attach', payments: ps }]
    return isMissing(b, m, thisMonth, payments) ? [{ bill: b, month: m, kind: 'missing', payments: [] }] : []
  }))
}

/** CODB: cost of doing business. Each item is a shared bill; every month's bill is logged and attached. */
export function Codb() {
  const bills = useSharedBills()
  const entities = useEntities()
  const months = codbMonths(bills.data)
  const thisMonth = months[months.length - 1]
  const payments = useSharedBillPayments(months[0])
  const [editing, setEditing] = useState<Partial<SharedBill> | null>(null)
  const [paying, setPaying] = useState<{ bill: SharedBill; period: string; editing?: SharedBillPayment } | null>(null)
  const [attaching, setAttaching] = useState<Need | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [showEnded, setShowEnded] = useState(false)
  const [uploading, setUploading] = useState<SharedBill | null>(null)
  const list = (bills.data ?? []).filter((b) => showEnded || b.status !== 'ended')
  const active = list.filter((b) => b.status === 'active')
  const monthly = sum(active.filter((b) => b.typical_amount_minor).map((b) => monthlyOf(BigInt(b.typical_amount_minor!), b.billing_frequency)))
  const live = (entities.data ?? []).filter((e) => e.stage !== 'closed' && e.stage !== 'closing')
  const untracked = billKinds.filter((k) => k.code !== '7490' && !(bills.data ?? []).some((b) => b.status !== 'ended' && b.category_code === k.code))
  const paid = (b: SharedBill, m: string) => (payments.data ?? []).filter((p) => p.bill_id === b.id && p.period_month === m)
  const needs = codbNeeds(active, payments.data ?? [], months)
  const ename = (id: string) => entities.data?.find((e) => e.id === id)?.legal_name ?? ''
  const sharedBy = (b: SharedBill) => {
    const ids = b.shared_bill_members.map((m) => m.entity_id)
    if (ids.length > 1 && ids.length === live.length && live.every((e) => ids.includes(e.id)))
      return b.split_method === 'equal' ? 'All businesses, equally' : 'All businesses, by percentage'
    return [...b.shared_bill_members].sort((x, y) => byBusinessName({ legal_name: ename(x.entity_id) }, { legal_name: ename(y.entity_id) }))
      .map((m) => b.split_method === 'percent' ? `${ename(m.entity_id)} ${Number(m.weight)}%` : ename(m.entity_id)).join(', ') || 'No one yet'
  }

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="CODB"
        subtitle="Cost of doing business: electricity, internet, phone, AI tools, trash, rent and the like, shared by your businesses. Log each bill and attach it; anything missing is flagged. Quarterly bills are expected every third month." />
      <div className="mb-4 flex items-center justify-between">
        <p className="text-sm text-muted">
          {active.length} tracked{monthly > 0n ? `, usually about ${formatMoney(monthly)} a month` : ''}. Each payment is split into every business's books.
        </p>
        <Button onClick={() => setEditing({ name: '', category_code: '7490' })}>Add an item</Button>
      </div>
      {needs.length > 0 && (
        <div className="mb-4 rounded-2xl border border-attention/30 bg-attention-soft px-5 py-3 text-sm">
          <p className="font-medium text-attention">{needs.length === 1 ? '1 bill needs' : `${needs.length} bills need`} attention</p>
          <ul className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
            {needs.slice(0, 12).map((n) => (
              <li key={`${n.bill.id}${n.month}`}>
                <button type="button" className="underline" onClick={() => n.kind === 'missing' ? setPaying({ bill: n.bill, period: n.month }) : setAttaching(n)}>
                  {n.bill.name}, {monthLabel(n.month, true)}: {n.kind === 'missing' ? 'not logged' : 'bill not attached'}
                </button>
              </li>
            ))}
            {needs.length > 12 && <li className="text-muted">and {needs.length - 12} more in the grid below</li>}
          </ul>
        </div>
      )}
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-muted">
                <th className="py-2 pr-3 font-medium">Item</th>
                {months.map((m, i) => <th key={m} className="whitespace-nowrap px-1.5 py-2 text-right font-medium">{monthLabel(m)}{i === 0 || m.slice(5, 7) === '01' ? ` ${m.slice(0, 4)}` : ''}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {billingSections.map((sec) => {
                const rows = list.filter((b) => sec.has(b.billing_frequency))
                if (rows.length === 0 && (sec.key !== 'monthly' || untracked.length === 0)) return null
                return (
                <Fragment key={sec.key}>
                <tr><td colSpan={months.length + 1} className="pb-1 pt-4 text-xs font-semibold uppercase tracking-wide text-muted">{sec.title}</td></tr>
              {rows.map((b) => (
                <Fragment key={b.id}>
                  <tr className={b.status !== 'active' ? 'opacity-60' : ''}>
                    <td className="min-w-56 py-2.5 pr-3 align-top">
                      <span className="font-medium">{b.name}</span>
                      {b.status !== 'active' && <span className="ml-2"><Badge tone="neutral">{statusLabel[b.status]}</Badge></span>}
                      <div className="text-xs text-muted">
                        {[b.vendor, b.typical_amount_minor ? `usually ${money(b.typical_amount_minor)}` : null,
                          billFrequencies.find(([k]) => k === b.billing_frequency)?.[1].toLowerCase()].filter(Boolean).join(' · ')}
                      </div>
                      <div className="text-xs text-muted">{sharedBy(b)}</div>
                      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                        {b.status !== 'ended' && <button type="button" className="font-medium text-accent" onClick={() => setPaying({ bill: b, period: thisMonth })}>Log a bill</button>}
                        {b.status !== 'ended' && <button type="button" className="font-medium text-accent" onClick={() => setUploading(b)}>Upload bills</button>}
                        <button type="button" className="text-muted hover:text-ink" onClick={() => setEditing(b)}>Edit</button>
                        <button type="button" className="text-muted hover:text-ink" onClick={() => setOpen(open === b.id ? null : b.id)}>{open === b.id ? 'Hide history' : 'History'}</button>
                      </div>
                    </td>
                    {months.map((m) => {
                      const ps = paid(b, m)
                      const missing = isMissing(b, m, thisMonth, payments.data ?? [])
                      const offMonth = b.billing_frequency === 'quarterly' && !billExpectedIn(b, m, latestPeriod(b, payments.data ?? []))
                      return (
                        <td key={m} className="whitespace-nowrap px-1.5 py-2.5 text-right align-top">
                          {ps.length ? (
                            <div>
                              <button type="button" title="Edit this bill" className="tabular hover:text-accent hover:underline"
                                onClick={() => setPaying({ bill: b, period: m, editing: ps[0] })}>{formatMoney(sum(ps.map((p) => BigInt(p.amount_minor))))}</button>
                              {!b.needs_bill ? null : ps.every((p) => p.has_bill)
                                ? <ViewBill payments={ps} />
                                : <button type="button" className="block w-full text-right text-xs text-attention underline"
                                    onClick={() => setAttaching({ bill: b, month: m, kind: 'attach', payments: ps })}>Attach bill</button>}
                            </div>
                          ) : b.status === 'ended' ? <span className="text-muted">—</span> : missing ? (
                            <button type="button" onClick={() => setPaying({ bill: b, period: m })}
                              className="rounded-md bg-problem-soft px-2 py-0.5 text-xs font-medium text-problem">Missing</button>
                          ) : offMonth ? (
                            <span className="text-xs text-line" title="No bill this month (billed every 3 months)">·</span>
                          ) : (
                            <button type="button" onClick={() => setPaying({ bill: b, period: m })} className="text-xs text-muted hover:text-accent">+ Log</button>
                          )}
                        </td>
                      )
                    })}
                  </tr>
                  {open === b.id && <tr><td colSpan={months.length + 1} className="bg-stone-50 px-4 py-3"><PaymentHistory bill={b} onEdit={(p) => setPaying({ bill: b, period: p.period_month, editing: p })} /></td></tr>}
                </Fragment>
              ))}
              {sec.key === 'monthly' && !bills.isLoading && untracked.map((k) => (
                <tr key={k.code} className="text-muted">
                  <td className="py-2.5 pr-3">{k.label}<div className="text-xs">Not tracked yet</div></td>
                  <td colSpan={months.length} className="py-2 text-right">
                    <Button variant="secondary" onClick={() => setEditing({ name: k.label, category_code: k.code })}>Start tracking</Button>
                  </td>
                </tr>
              ))}
                </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
        {bills.isLoading && <p className="py-4 text-sm text-muted">Loading…</p>}
      </Card>
      {(bills.data ?? []).some((b) => b.status === 'ended') && (
        <button type="button" className="mt-3 text-sm text-muted underline" onClick={() => setShowEnded(!showEnded)}>{showEnded ? 'Hide ended items' : 'Show ended items'}</button>
      )}
      {editing && <BillForm initial={editing} onClose={() => setEditing(null)} />}
      {paying && <PayBill bill={paying.bill} period={paying.period} editing={paying.editing} onClose={() => setPaying(null)} />}
      {attaching && <AttachBill need={attaching} onClose={() => setAttaching(null)} />}
      {uploading && <UploadBills bill={uploading} onClose={() => setUploading(null)} />}
    </div>
  )
}

function AttachBill({ need, onClose }: { need: Need; onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const qc = useQueryClient()
  async function save() {
    if (!file) return
    setSaving(true); setError(null)
    try {
      for (const p of need.payments.filter((x) => !x.has_bill)) {
        for (const l of await paymentLines(p.source_transaction_id)) {
          await saveReceipt(l.entity_id, l.id, file, `Bill: ${need.bill.name} ${monthLabel(need.month, true)}`, p.paid_on)
        }
      }
      for (const k of ['shared_bill_payments', 'shared_bill_history', 'expenses', 'documents']) void qc.invalidateQueries({ queryKey: [k] })
      onClose()
    } catch (err) { setError(err) } finally { setSaving(false) }
  }
  return (
    <Dialog open title={`Attach the ${monthLabel(need.month, true)} bill`} onClose={onClose}>
      <p className="mb-3 text-sm text-muted">{need.bill.name}. A copy is kept with each business's share of the payment.</p>
      <ReceiptPicker file={file} onFile={setFile} onGuess={() => {}} />
      <ErrorNote error={error} />
      <DialogFooter>
        <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
        <Button type="button" disabled={!file || saving || (!!file && file.size > MAX_BYTES)} onClick={() => void save()}>{saving ? 'Saving…' : 'Attach'}</Button>
      </DialogFooter>
    </Dialog>
  )
}

/** "Bill attached" that opens the stored bill. */
function ViewBill({ payments, align = 'right' }: { payments: SharedBillPayment[]; align?: 'left' | 'right' }) {
  const [error, setError] = useState<unknown>(null)
  const doc = payments.find((p) => p.bill_document_id)?.bill_document_id
  if (!doc) return <div className={`text-xs text-good ${align === "left" ? "text-left" : "text-right"}`}>Bill attached</div>
  return (
    <>
      <button type="button" title="Open the bill" className={`block w-full text-xs text-good underline hover:text-accent ${align === "left" ? "text-left" : "text-right"}`}
        onClick={() => { setError(null); openDocument(doc).catch(setError) }}>View bill</button>
      {error != null && <ErrorNote error={error} />}
    </>
  )
}

function PaymentHistory({ bill, onEdit }: { bill: SharedBill; onEdit: (p: SharedBillPayment) => void }) {
  const payments = useBillPaymentHistory(bill.id)
  const remove = useVoidSharedBillPayment()
  const list = payments.data ?? []
  if (payments.isLoading) return <p className="text-sm text-muted">Loading…</p>
  if (!list.length) return <p className="text-sm text-muted">No bills logged yet.</p>
  return (
    <div>
      <ul className="divide-y divide-line text-sm">
        {list.map((p) => (
          <li key={p.payment_id} className="flex items-center gap-4 py-1.5">
            <span className="w-32 font-medium">{monthLabel(p.period_month, true)}</span>
            <span className="w-32 text-muted">Paid {formatDate(p.paid_on)}</span>
            <span className={`tabular w-24 text-right ${p.voided_at ? 'text-muted line-through' : ''}`}>{money(p.amount_minor)}</span>
            <span className="flex-1 text-muted">{p.voided_at ? 'Removed' : p.has_bill ? <ViewBill payments={[p]} align="left" /> : bill.needs_bill ? 'No bill attached' : ''}</span>
            {!p.voided_at && <Button variant="quiet" onClick={() => onEdit(p)}>Edit</Button>}
            {!p.voided_at && (
              <Button variant="quiet" disabled={remove.isPending}
                onClick={() => { if (confirm('Remove this payment? Every business\'s share is reversed in its books.')) remove.mutate(p.payment_id) }}>Remove</Button>
            )}
          </li>
        ))}
      </ul>
      <ErrorNote error={remove.error} />
    </div>
  )
}

/** Who shares a bill and how: everyone ticked to start, equal unless switched to percentages. */
function MembersPicker({ members, method, onChange, onMethod, preview }: {
  members: { entity_id: string; weight: number }[]; method: 'equal' | 'percent'
  onChange: (m: { entity_id: string; weight: number }[]) => void; onMethod: (m: 'equal' | 'percent') => void; preview: Cents | null
}) {
  const entities = useEntities()
  const all = (entities.data ?? []).filter((e) => e.stage !== 'closed' || members.some((m) => m.entity_id === e.id))
  const shares = preview ? sharesOf(preview, members) : new Map<string, Cents>()
  const totalPct = members.reduce((a, m) => a + Number(m.weight), 0)
  return (
    <div>
      <div className="mb-2 flex items-center justify-between text-sm">
        <span className="font-medium">Shared by</span>
        <div className="flex gap-1 rounded-lg bg-stone-100 p-0.5 text-xs">
          {([['equal', 'Split equally'], ['percent', 'By percentage']] as const).map(([k, label]) => (
            <button key={k} type="button" onClick={() => {
              onMethod(k)
              const even = members.length ? Math.round((100 / members.length) * 100) / 100 : 0
              onChange(members.map((m) => ({ ...m, weight: k === 'equal' ? 1 : even })))
            }} className={`rounded-md px-3 py-1 ${method === k ? 'bg-card font-medium shadow-sm' : 'text-muted'}`}>{label}</button>
          ))}
        </div>
      </div>
      <ul className="space-y-1.5 text-sm">
        {all.map((e) => {
          const m = members.find((x) => x.entity_id === e.id)
          return (
            <li key={e.id} className="flex items-center gap-3">
              <input type="checkbox" checked={!!m} aria-label={e.legal_name} onChange={() => onChange(m
                ? members.filter((x) => x.entity_id !== e.id)
                : [...members, { entity_id: e.id, weight: method === 'equal' ? 1 : 0.01 }])} />
              <span className="flex-1">{e.legal_name}</span>
              {m && method === 'percent' && (
                <span className="flex items-center gap-1">
                  <Input className="w-20 text-right" inputMode="decimal" aria-label={`${e.legal_name} percent`} value={String(m.weight)}
                    onChange={(ev) => onChange(members.map((x) => x.entity_id === e.id ? { ...x, weight: Number(ev.target.value) || 0 } : x))} />%
                </span>
              )}
              {m && <span className="tabular w-24 text-right text-muted">{shares.has(e.id) ? formatMoney(shares.get(e.id)!) : ''}</span>}
            </li>
          )
        })}
      </ul>
      {method === 'percent' && members.length > 0 && Math.abs(totalPct - 100) > 0.001 && (
        <p className="mt-2 text-sm text-attention">The percentages add up to {Math.round(totalPct * 100) / 100}%, not 100%.</p>
      )}
    </div>
  )
}

function BillForm({ initial, onClose }: { initial: Partial<SharedBill>; onClose: () => void }) {
  const entities = useEntities()
  const accounts = useFinancialAccounts()
  const save = useSaveSharedBill()
  const live = (entities.data ?? []).filter((e) => e.stage !== 'closed' && e.stage !== 'closing')
  const [f, setF] = useState({
    name: initial.name ?? '', vendor: initial.vendor ?? '', category_code: initial.category_code ?? '7420',
    amount: initial.typical_amount_minor ? toDecimal(BigInt(initial.typical_amount_minor)) : '',
    billing_frequency: initial.billing_frequency ?? 'monthly', next_due_date: initial.next_due_date ?? '',
    account: payFromValue(initial.paying_financial_account_id, accounts.data ?? []), status: initial.status ?? 'active', notes: initial.notes ?? '',
    tracked_since: (initial.tracked_since ?? '').slice(0, 7) || defaultTrackFrom(),
    needs_bill: initial.needs_bill ?? (initial.category_code ?? '7420') !== '7400',
  })
  const [method, setMethod] = useState<'equal' | 'percent'>(initial.split_method ?? 'equal')
  const [members, setMembers] = useState(initial.shared_bill_members?.map((m) => ({ entity_id: m.entity_id, weight: Number(m.weight) }))
    ?? live.map((e) => ({ entity_id: e.id, weight: 1 })))
  const [problem, setProblem] = useState('')
  const [accountError, setAccountError] = useState<unknown>(null)
  const up = (p: Partial<typeof f>) => { setProblem(''); setF((v) => ({ ...v, ...p })) }
  const kindLabel = (code: string) => billKinds.find((k) => k.code === code)?.label

  async function submit(e: FormEvent) {
    e.preventDefault()
    const amount = f.amount.trim() ? tryCents(f.amount) : null
    if (f.amount.trim() && !amount) return setProblem('Enter the usual amount like 89.99, or leave it blank if it changes every time.')
    if (!members.length) return setProblem('Tick at least one business that shares this bill.')
    if (method === 'percent' && members.some((m) => !(m.weight > 0))) return setProblem('Give every ticked business a percentage above zero.')
    let account: string | null = null
    try { account = f.account ? await resolvePayFrom(f.account, accounts.data ?? []) : null } catch (err) { return setAccountError(err) }
    await save.mutateAsync({
      id: initial.id, name: f.name.trim(), vendor: f.vendor.trim() || null, category_code: f.category_code,
      typical_amount_minor: amount == null ? null : (amount.toString() as unknown as number), billing_frequency: f.billing_frequency,
      next_due_date: f.next_due_date || null, paying_financial_account_id: account, split_method: method, tracked_since: `${f.tracked_since}-01`, needs_bill: f.needs_bill,
      status: f.status as SharedBill['status'], notes: f.notes.trim() || null, members,
    })
    onClose()
  }

  return (
    <Dialog open title={initial.id ? 'Edit shared bill' : 'Add a shared bill'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="What kind of bill?">
          <div className="flex flex-wrap gap-1.5">
            {billKinds.map((k) => (
              <button key={k.code} type="button"
                onClick={() => up({ category_code: k.code, needs_bill: k.code !== '7400', name: !f.name || f.name === kindLabel(f.category_code) ? k.label : f.name })}
                className={`rounded-full border px-3 py-1 text-sm ${f.category_code === k.code ? 'border-accent bg-accent-soft text-accent' : 'border-line hover:border-accent/50'}`}>{k.label}</button>
            ))}
          </div>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Name"><Input required value={f.name} onChange={(e) => up({ name: e.target.value })} placeholder="e.g. Home office internet" /></Field>
          <Field label="Company"><Input value={f.vendor} onChange={(e) => up({ vendor: e.target.value })} placeholder="Who sends the bill" /></Field>
          <Field label="Usual amount" hint="Leave blank if it changes every time">
            <Input inputMode="decimal" className="tabular" placeholder="0.00" value={f.amount} onChange={(e) => up({ amount: e.target.value })} />
          </Field>
          <Field label="Billed"><Select value={f.billing_frequency} onChange={(e) => up({ billing_frequency: e.target.value })} options={billFrequencies} /></Field>
          <Field label="Track bills from" hint="Months from here on are flagged if no bill is logged">
            <Input type="month" required value={f.tracked_since} onChange={(e) => up({ tracked_since: e.target.value })} />
          </Field>
          <Field label="Next due"><Input type="date" value={f.next_due_date} onChange={(e) => up({ next_due_date: e.target.value })} /></Field>
          <Field label="Usually paid from">
            <Select value={f.account} onChange={(e) => up({ account: e.target.value })}
              options={[['', 'Choose when paying'], ...personalChoices, ...(accounts.data ?? []).filter((a) => a.is_active && !isAutoPersonal(a))
                .map((a) => [a.id, `${a.nickname}${a.mask ? ` ··${a.mask}` : ''}`] as const)]} />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.needs_bill} onChange={(e) => up({ needs_bill: e.target.checked })} />
          Each payment comes with a bill to attach <span className="text-muted">(untick for rent and other costs without one)</span>
        </label>
        <MembersPicker members={members} method={method} onChange={(m) => { setProblem(''); setMembers(m) }} onMethod={setMethod} preview={tryCents(f.amount)} />
        {initial.id && (
          <Field label="Status">
            <Select value={f.status} onChange={(e) => up({ status: e.target.value as SharedBill['status'] })}
              options={[['active', 'Active'], ['paused', 'Paused (no reminders)'], ['ended', 'Ended (cancelled or moved out)']]} />
          </Field>
        )}
        <Field label="Notes (optional)"><TextArea value={f.notes} onChange={(e) => up({ notes: e.target.value })} placeholder="Account number, how the split was decided…" /></Field>
        {problem && <p className="text-sm text-problem">{problem}</p>}
        <ErrorNote error={save.error ?? accountError} />
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

function PayBill({ bill, period, editing, onClose }: { bill: SharedBill; period: string; editing?: SharedBillPayment; onClose: () => void }) {
  const accounts = useFinancialAccounts()
  const allBills = useSharedBills()
  const [elsewhere, setElsewhere] = useState<SharedBill | null>(null)
  const entities = useEntities()
  const pay = usePaySharedBill()
  const update = useUpdateSharedBillPayment()
  const [f, setF] = useState(editing ? {
    amount: toDecimal(BigInt(editing.amount_minor)), date: editing.paid_on, account: payFromValue(editing.financial_account_id, accounts.data ?? []),
    owner: (editing.owner_treatment ?? '') as '' | 'contribution' | 'due_to_owner', month: editing.period_month.slice(0, 7),
  } : {
    amount: bill.typical_amount_minor ? toDecimal(BigInt(bill.typical_amount_minor)) : '',
    date: today(), account: payFromValue(bill.paying_financial_account_id, accounts.data ?? []), owner: '' as '' | 'contribution' | 'due_to_owner',
    month: period.slice(0, 7),
  })
  const [receipt, setReceipt] = useState<File | null>(null)
  const [problem, setProblem] = useState<unknown>(null)
  const [receiptError, setReceiptError] = useState<unknown>(null)
  const [saving, setSaving] = useState(false)
  const cents = tryCents(f.amount)
  const payer = isPersonalChoice(f.account) ? { ownership: 'personal' } : accounts.data?.find((a) => a.id === f.account)
  const personal = payer?.ownership === 'personal'
  // A bill counts by the month it covers (Patrick 2026-12-12): the bill's businesses
  // formed by that month's end share it; if none were, every business formed by then
  // does (the database applies the same rule).
  const monthEnd = (() => { const [y, m] = f.month.split('-').map(Number); return y && m ? new Date(y, m, 0).toLocaleDateString('en-CA') : f.date })()
  const formed = (id: string) => { const e = entities.data?.find((x) => x.id === id); return !!e && existedOn(e, monthEnd, entities.data) }
  const sharing = (() => {
    const own = bill.shared_bill_members.filter((m) => formed(m.entity_id)).map((m) => ({ entity_id: m.entity_id, weight: Number(m.weight) }))
    if (own.length || !entities.data) return own
    return entities.data.filter((e) => e.stage !== 'closing' && e.stage !== 'closed' && existedOn(e, monthEnd, entities.data)).map((e) => ({ entity_id: e.id, weight: 1 }))
  })()
  const skipped = entities.data ? bill.shared_bill_members.filter((m) => !formed(m.entity_id)) : []
  const shares = cents ? sharesOf(cents, sharing) : new Map<string, Cents>()
  const ename = (id: string) => entities.data?.find((e) => e.id === id)?.legal_name ?? ''

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!cents) return setProblem(new Error('Enter the amount paid, like 89.99'))
    setSaving(true); setProblem(null)
    try {
      const account = await resolvePayFrom(f.account, accounts.data ?? [])
      const input = { date: f.date, amountMinor: cents, account, ownerTreatment: personal ? f.owner || null : null, period: `${f.month}-01` }
      const { lines } = editing ? await update.mutateAsync({ payment: editing.payment_id, ...input }) : await pay.mutateAsync({ bill: bill.id, ...input })
      if (receipt) {
        try {
          for (const l of lines) await saveReceipt(l.entity_id, l.id, receipt, `Bill: ${bill.name} ${monthLabel(`${f.month}-01`, true)}`, f.date)
        } catch (err) { setSaving(false); return setReceiptError(err) }
      }
      onClose()
    } catch (err) { setProblem(err) } finally { setSaving(false) }
  }

  return (
    <Dialog open title={editing ? `Edit the ${bill.name} bill` : `Log the ${bill.name} bill`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {editing?.has_bill ? (
          <p className="rounded-lg bg-good-soft px-3 py-2 text-sm">The attached bill stays with it. Each business's books are updated to match.
            {editing.bill_document_id && <> <button type="button" className="font-medium text-accent underline"
              onClick={() => void openDocument(editing.bill_document_id!)}>View the bill</button></>}</p>
        ) : (
          <>
            <ReceiptPicker file={receipt} onFile={setReceipt} title="Attach the bill" onGuess={() => {}} onText={(text) => {
              setElsewhere(billBelongsElsewhere(text, bill, allBills.data ?? []))
              const g = parseBill(text)
              setF((x) => ({ ...x, amount: g.amount ?? x.amount, month: g.month ?? x.month, date: g.month ? paidDateGuess(g.dueDate) : x.date }))
            }} />
            {!receipt && <p className="-mt-2 text-xs text-muted">The amount and month are read from the bill. Check them before saving.</p>}
            {receipt && elsewhere && <p className="-mt-2 rounded-lg bg-attention-soft px-3 py-2 text-sm text-attention">
              This looks like a {elsewhere.vendor} bill, which goes under {elsewhere.name}. Cancel and log it there instead.</p>}
          </>
        )}
        <Field label="Bill for" hint="The month this bill covers">
          <Input type="month" required value={f.month} onChange={(e) => setF({ ...f, month: e.target.value })} />
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Amount paid"><Input required autoFocus inputMode="decimal" className="tabular" placeholder="0.00" value={f.amount}
            onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
          <Field label="Date paid"><Input type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Paid from">
            <Select required value={f.account} onChange={(e) => setF({ ...f, account: e.target.value })}
              options={[['', 'Choose…'], ...personalChoices, ...(accounts.data ?? []).filter((a) => a.is_active && !isAutoPersonal(a))
                .map((a) => [a.id, `${a.nickname}${a.mask ? ` ··${a.mask}` : ''}`] as const)]} />
          </Field>
        </div>
        {personal && (
          <Field label="You paid this personally. How should each business record its share?"
            hint="Your CPA can advise which fits. The app records your choice and does not decide tax treatment.">
            <Select required value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value as typeof f.owner })}
              options={[['', 'Choose…'], ['contribution', 'Owner contribution (money put into the business)'], ['due_to_owner', 'Owed back to me (reimbursement or loan)']]} />
          </Field>
        )}
        <div className="rounded-lg bg-accent-soft px-3 py-2 text-sm">
          <p className="mb-1 text-accent">Each business's share</p>
          <ul className="space-y-0.5">
            {[...sharing].sort((a, b) => byBusinessName({ legal_name: ename(a.entity_id) }, { legal_name: ename(b.entity_id) })).map((m) => (
              <li key={m.entity_id} className="flex justify-between"><span>{ename(m.entity_id)}</span>
                <span className="tabular">{shares.has(m.entity_id) ? formatMoney(shares.get(m.entity_id)!) : '—'}</span></li>
            ))}
            {sharing.length === 0 && <li className="text-problem">No business had been formed yet by the end of this month.</li>}
          </ul>
          {skipped.length > 0 && (
            <p className="mt-1 text-xs text-muted">
              Not included: {skipped.map((m) => ename(m.entity_id)).join(', ')} (not formed by the end of this month).
              {!bill.shared_bill_members.some((m) => formed(m.entity_id)) && sharing.length > 0 && ' None of this bill\'s businesses had been formed, so the businesses that had share it.'}
            </p>
          )}
          <p className="mt-1 text-xs text-muted">To change who shares it, edit the bill first.</p>
        </div>
        <ErrorNote error={problem} />
        {receiptError != null && (
          <div className="rounded-lg bg-attention-soft px-3 py-2 text-sm">
            The payment was saved, but the receipt could not be stored. You can add it from the expense list. <ErrorNote error={receiptError} />
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>{receiptError != null ? 'Close' : 'Cancel'}</Button>
          <Button type="submit" disabled={saving || receiptError != null || (!!receipt && receipt.size > MAX_BYTES)}>{saving ? 'Saving…' : editing ? 'Save changes' : 'Save bill'}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

/** On a business's Subscriptions tab: the shared bills it pays part of. */
export function BusinessSharedBills({ entityId }: { entityId: string }) {
  const bills = useSharedBills()
  const mine = (bills.data ?? []).filter((b) => b.status !== 'ended' && b.shared_bill_members.some((m) => m.entity_id === entityId))
  if (!mine.length) {
    return <p className="mt-6 text-sm text-muted">Shares phone, internet, AI tools, utilities or rent with your other businesses? <Link className="text-accent underline" to="/codb">Track them under CODB</Link>.</p>
  }
  return (
    <div className="mt-8">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-lg font-semibold">Shared bills (CODB)</h2>
        <Link className="text-sm text-accent" to="/codb">Open CODB</Link>
      </div>
      <Card>
        <Table head={['Bill', 'Share', 'Usually (this business)', 'Next due']}>
          {mine.map((b) => {
            const members = b.shared_bill_members.map((m) => ({ entity_id: m.entity_id, weight: Number(m.weight) }))
            const total = members.reduce((a, m) => a + m.weight, 0)
            const me = members.find((m) => m.entity_id === entityId)!
            const share = b.typical_amount_minor ? sharesOf(BigInt(b.typical_amount_minor), members).get(entityId) : null
            return (
              <tr key={b.id}>
                <Td><span className="font-medium">{b.name}</span>{b.vendor && <div className="text-xs text-muted">{b.vendor}</div>}</Td>
                <Td className="tabular">{Math.round((me.weight / total) * 1000) / 10}% <span className="text-muted">of {members.length}</span></Td>
                <Td className="tabular">{share != null ? formatMoney(share) : <span className="text-muted">Varies</span>}
                  <span className="text-muted"> / {billFrequencies.find(([k]) => k === b.billing_frequency)?.[1].toLowerCase()}</span></Td>
                <Td>{b.next_due_date ? formatDate(b.next_due_date) : '—'}</Td>
              </tr>
            )
          })}
        </Table>
      </Card>
    </div>
  )
}

/** Dashboard strip, shown only when a CODB bill needs attention. */
export function CodbAlert() {
  const bills = useSharedBills()
  const months = codbMonths(bills.data)
  const payments = useSharedBillPayments(months[0])
  if (!bills.data || !payments.data) return null
  const needs = codbNeeds(bills.data.filter((b) => b.status === 'active'), payments.data, months)
  if (!needs.length) return null
  return (
    <Link to="/codb" className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl border border-attention/30 bg-attention-soft px-5 py-3 text-sm">
      <span className="font-medium text-attention">CODB: {needs.length === 1 ? '1 bill needs' : `${needs.length} bills need`} attention</span>
      <span>{needs.slice(0, 4).map((n) => `${n.bill.name} ${monthLabel(n.month)} ${n.kind === 'missing' ? 'not logged' : 'not attached'}`).join(', ')}{needs.length > 4 ? '…' : ''}</span>
    </Link>
  )
}

type BatchRow = { key: string; file: File; status: 'reading' | 'ready' | 'saved' | 'failed'; month: string; amount: string; date: string; error?: string
  /** Another item this bill looks like it belongs to, and whether to log it there. */
  elsewhere?: SharedBill; moveTo?: boolean }

/** Upload several bills for one item at once: each is read on this device, matched to its month, and logged with the bill attached. */
function UploadBills({ bill, onClose }: { bill: SharedBill; onClose: () => void }) {
  const accounts = useFinancialAccounts()
  const allBills = useSharedBills()
  const pay = usePaySharedBill()
  const existing = useSharedBillPayments('2000-01-01')
  const [rows, setRows] = useState<BatchRow[]>([])
  const [account, setAccount] = useState(payFromValue(bill.paying_financial_account_id, accounts.data ?? []))
  const [owner, setOwner] = useState<'' | 'contribution' | 'due_to_owner'>('')
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<unknown>(null)
  const payer = isPersonalChoice(account) ? { ownership: 'personal' } : accounts.data?.find((a) => a.id === account)
  const personal = payer?.ownership === 'personal'
  const patch = (key: string, p: Partial<BatchRow>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)))
  const logged = (month: string) => (existing.data ?? []).some((p) => p.bill_id === bill.id && p.period_month === `${month}-01`)

  async function add(files: FileList | null) {
    const picked = [...(files ?? [])].filter((f) => f.size <= MAX_BYTES)
    const fresh = picked.map((file, i) => ({ key: `${Date.now()}-${i}-${file.name}`, file, status: 'reading' as const, month: '', amount: '', date: today() }))
    setRows((rs) => [...rs, ...fresh])
    const ocr = await import('./ocr').catch(() => null)
    for (const r of fresh) {
      try {
        if (!ocr) throw new Error('The receipt reader did not load.')
        const text = await ocr.extractReceiptText(r.file, () => {}, () => {})
        const g = parseBill(text)
        const elsewhere = billBelongsElsewhere(text, bill, allBills.data ?? []) ?? undefined
        patch(r.key, { status: 'ready', month: g.month ?? '', amount: g.amount ?? '', date: g.month ? paidDateGuess(g.dueDate) : today(),
          elsewhere, moveTo: !!elsewhere })
      } catch {
        patch(r.key, { status: 'ready', error: "Couldn't read this one. Fill in the month and amount." })
      }
    }
  }

  const todo = rows.filter((r) => r.status === 'ready')
  const invalid = todo.some((r) => !/^\d{4}-\d{2}$/.test(r.month) || !tryCents(r.amount) || !r.date)

  async function saveAll() {
    setSaving(true); setProblem(null)
    try {
      const acct = await resolvePayFrom(account, accounts.data ?? [])
      for (const r of [...todo].sort((a, b) => a.month.localeCompare(b.month))) {
        try {
          const target = r.moveTo && r.elsewhere ? r.elsewhere : bill
          const { lines } = await pay.mutateAsync({ bill: target.id, date: r.date, amountMinor: tryCents(r.amount)!, account: acct,
            ownerTreatment: personal ? owner || null : null, period: `${r.month}-01` })
          for (const l of lines) await saveReceipt(l.entity_id, l.id, r.file, `Bill: ${target.name} ${monthLabel(`${r.month}-01`, true)}`, r.date)
          patch(r.key, { status: 'saved', error: undefined })
        } catch (err) { patch(r.key, { status: 'failed', error: (err as Error).message }) }
      }
    } catch (err) { setProblem(err) } finally { setSaving(false) }
  }

  const done = rows.length > 0 && rows.every((r) => r.status === 'saved')
  return (
    <Dialog open wide title={`Upload ${bill.name} bills`} onClose={onClose}>
      <div className="space-y-4">
        <label className="block cursor-pointer rounded-xl border border-dashed border-line bg-page p-4 text-sm hover:border-accent/50">
          <span className="font-medium">Choose bills</span>
          <span className="ml-2 text-muted">Pick as many as you like (photos or PDFs). Each one is read on this device for its amount and month.</span>
          <input type="file" multiple accept="image/*,application/pdf" className="sr-only" onChange={(e) => { void add(e.target.files); e.target.value = '' }} />
        </label>
        {rows.length > 0 && (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-muted"><th className="py-1 font-medium">Bill</th><th className="font-medium">Month</th><th className="font-medium">Amount</th><th className="font-medium">Date paid</th><th /></tr></thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.key} className="align-top">
                  <td className="max-w-48 truncate py-1.5 pr-2" title={r.file.name}>{r.file.name}
                    {r.error && <div className="whitespace-normal text-xs text-attention">{r.error}</div>}
                    {r.status === 'ready' && r.month && logged(r.month) && <div className="whitespace-normal text-xs text-attention">That month already has a bill logged; this adds another.</div>}
                    {r.elsewhere && r.status !== 'reading' && (
                      <label className="mt-0.5 flex items-start gap-1.5 whitespace-normal text-xs text-accent">
                        <input type="checkbox" checked={!!r.moveTo} disabled={r.status === 'saved'} onChange={(e) => patch(r.key, { moveTo: e.target.checked })} />
                        <span>This is a {r.elsewhere.vendor} bill: log it under {r.elsewhere.name}</span>
                      </label>
                    )}
                  </td>
                  {r.status === 'reading' ? <td colSpan={3} className="py-1.5 text-muted">Reading…</td> : (
                    <>
                      <td className="py-1 pr-2"><Input type="month" aria-label="Month" value={r.month} disabled={r.status === 'saved'} onChange={(e) => patch(r.key, { month: e.target.value })} /></td>
                      <td className="py-1 pr-2"><Input className="w-28 text-right tabular" inputMode="decimal" aria-label="Amount" value={r.amount} disabled={r.status === 'saved'} onChange={(e) => patch(r.key, { amount: e.target.value })} /></td>
                      <td className="py-1 pr-2"><Input type="date" aria-label="Date paid" value={r.date} disabled={r.status === 'saved'} onChange={(e) => patch(r.key, { date: e.target.value })} /></td>
                    </>
                  )}
                  <td className="py-1.5 text-right">
                    {r.status === 'saved' ? <span className="text-good">Saved</span>
                      : <button type="button" className="text-muted hover:text-ink" disabled={saving} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>Remove</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Paid from">
            <Select required value={account} onChange={(e) => setAccount(e.target.value)}
              options={[['', 'Choose…'], ...personalChoices, ...(accounts.data ?? []).filter((a) => a.is_active && !isAutoPersonal(a))
                .map((a) => [a.id, `${a.nickname}${a.mask ? ` ··${a.mask}` : ''}`] as const)]} />
          </Field>
          {personal && (
            <Field label="Paid personally. How should each business record it?">
              <Select required value={owner} onChange={(e) => setOwner(e.target.value as typeof owner)}
                options={[['', 'Choose…'], ['contribution', 'Owner contribution'], ['due_to_owner', 'Owed back to me']]} />
            </Field>
          )}
        </div>
        <ErrorNote error={problem} />
      </div>
      <DialogFooter>
        <Button type="button" variant="secondary" onClick={onClose}>{done ? 'Close' : 'Cancel'}</Button>
        {!done && <Button type="button" disabled={saving || todo.length === 0 || invalid || !account || (personal && !owner)} onClick={() => void saveAll()}>
          {saving ? 'Saving…' : `Save ${todo.length} bill${todo.length === 1 ? '' : 's'}`}</Button>}
      </DialogFooter>
    </Dialog>
  )
}
