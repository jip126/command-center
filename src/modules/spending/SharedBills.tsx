import { Fragment, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { daysFromToday, formatDate, today } from '../../lib/dates'
import { formatMoney, parseMoney, sum, toDecimal, type Cents } from '../../lib/money'
import { Badge, Button, Card, Dialog, DialogFooter, ErrorNote, Field, Input, PageHeader, Select, Table, Td, TextArea } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { byBusinessName } from '../entities/types'
import { saveReceipt, MAX_BYTES } from '../documents/api'
import { isAutoPersonal, isPersonalChoice, personalChoices, resolvePayFrom, useFinancialAccounts, useLedgerAccounts } from './api'
import { ReceiptPicker } from './ReceiptPicker'
import {
  billFrequencies, billKinds, monthlyOf, sharesOf, useSaveSharedBill, usePaySharedBill, useSharedBillPayments, useSharedBills,
  useVoidSharedBillPayment, type SharedBill,
} from './sharedBills'

const statusLabel = { active: 'Active', paused: 'Paused', ended: 'Ended' } as const
const money = (cents: number | string | null | undefined) => (cents == null ? '' : formatMoney(BigInt(cents)))
const tryCents = (s: string): Cents | null => { try { const c = parseMoney(s); return c > 0n ? c : null } catch { return null } }

/** Phone, internet, AI tools, power, trash, rent: bills several businesses share. */
export function SharedBills() {
  const bills = useSharedBills()
  const entities = useEntities()
  const accounts = useFinancialAccounts()
  const ledger = useLedgerAccounts()
  const [editing, setEditing] = useState<Partial<SharedBill> | null>(null)
  const [paying, setPaying] = useState<SharedBill | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const list = bills.data ?? []
  const active = list.filter((b) => b.status === 'active')
  const monthly = sum(active.filter((b) => b.typical_amount_minor).map((b) => monthlyOf(BigInt(b.typical_amount_minor!), b.billing_frequency)))
  const ename = (id: string) => entities.data?.find((e) => e.id === id)?.legal_name ?? ''
  const live = (entities.data ?? []).filter((e) => e.stage !== 'closed' && e.stage !== 'closing')
  const category = (code: string) => ledger.data?.find((a) => a.code === code && a.account_type === 'expense')?.name ?? code
  const soon = daysFromToday(7)

  const sharedBy = (b: SharedBill) => {
    const ids = b.shared_bill_members.map((m) => m.entity_id)
    if (ids.length > 1 && ids.length === live.length && live.every((e) => ids.includes(e.id)))
      return b.split_method === 'equal' ? 'All businesses, equally' : 'All businesses, by percentage'
    const names = [...b.shared_bill_members].sort((x, y) => byBusinessName({ legal_name: ename(x.entity_id) }, { legal_name: ename(y.entity_id) }))
      .map((m) => b.split_method === 'percent' ? `${ename(m.entity_id)} ${Number(m.weight)}%` : ename(m.entity_id))
    return names.join(', ') || 'No one yet'
  }

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Shared bills and utilities"
        subtitle="Phone, internet, AI tools, power, heating and air, trash and rent that your businesses share. Each payment is split and recorded in every business's books." />
      <div className="mb-4 flex items-center justify-between">
        <p className="text-sm text-muted">
          {active.length} active{monthly > 0n ? `, usually about ${formatMoney(monthly)} a month` : ''}. Each business's share appears in its Cash Flow tab.
        </p>
        <Button onClick={() => setEditing({})}>Add shared bill</Button>
      </div>
      {list.length === 0 && !bills.isLoading ? (
        <Card>
          <p className="text-sm text-muted">Start with one of these. You can change the name, amount and who shares it.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            {billKinds.map((k) => (
              <button key={k.code} type="button" onClick={() => setEditing({ name: k.label, category_code: k.code })}
                className="rounded-full border border-line bg-card px-4 py-1.5 text-sm hover:border-accent/50 hover:text-accent">{k.label}</button>
            ))}
          </div>
        </Card>
      ) : (
        <Card>
          <Table head={['Bill', 'Shared by', 'Usually', 'Next due', 'Paid from', 'Status', '']} empty={bills.isLoading ? 'Loading…' : undefined}>
            {list.map((b) => {
              const due = b.next_due_date && b.status === 'active' && b.next_due_date <= soon
              return (
                <Fragment key={b.id}>
                  <tr>
                    <Td>
                      <span className="font-medium">{b.name}</span>
                      <div className="text-xs text-muted">{[b.vendor, category(b.category_code)].filter(Boolean).join(' · ')}</div>
                    </Td>
                    <Td className="text-sm">{sharedBy(b)}</Td>
                    <Td className="tabular whitespace-nowrap">{b.typical_amount_minor ? money(b.typical_amount_minor) : <span className="text-muted">Varies</span>}
                      <span className="text-muted"> / {billFrequencies.find(([k]) => k === b.billing_frequency)?.[1].toLowerCase()}</span></Td>
                    <Td className={due ? 'font-medium text-attention' : ''}>{b.next_due_date ? formatDate(b.next_due_date) : '—'}</Td>
                    <Td className="text-muted">{accounts.data?.find((a) => a.id === b.paying_financial_account_id)?.nickname ?? '—'}</Td>
                    <Td><Badge tone={b.status === 'active' ? 'good' : 'neutral'}>{statusLabel[b.status]}</Badge></Td>
                    <Td className="whitespace-nowrap text-right">
                      {b.status !== 'ended' && <Button onClick={() => setPaying(b)}>Record payment</Button>}
                      <Button variant="quiet" onClick={() => setOpen(open === b.id ? null : b.id)}>{open === b.id ? 'Hide history' : 'History'}</Button>
                      <Button variant="quiet" onClick={() => setEditing(b)}>Edit</Button>
                    </Td>
                  </tr>
                  {open === b.id && <tr><td colSpan={7} className="bg-stone-50 px-4 py-3"><PaymentHistory bill={b} /></td></tr>}
                </Fragment>
              )
            })}
          </Table>
        </Card>
      )}
      {editing && <BillForm initial={editing} onClose={() => setEditing(null)} />}
      {paying && <PayBill bill={paying} onClose={() => setPaying(null)} />}
    </div>
  )
}

function PaymentHistory({ bill }: { bill: SharedBill }) {
  const payments = useSharedBillPayments(bill.id)
  const remove = useVoidSharedBillPayment()
  const list = payments.data ?? []
  if (payments.isLoading) return <p className="text-sm text-muted">Loading…</p>
  if (!list.length) return <p className="text-sm text-muted">No payments recorded yet.</p>
  return (
    <div>
      <ul className="divide-y divide-line text-sm">
        {list.map((p) => (
          <li key={p.id} className="flex items-center gap-4 py-1.5">
            <span className="w-28">{formatDate(p.paid_on)}</span>
            <span className={`tabular w-28 text-right ${p.voided_at ? 'text-muted line-through' : ''}`}>{money(p.amount_minor)}</span>
            <span className="flex-1 text-muted">{p.voided_at ? 'Removed' : ''}</span>
            {!p.voided_at && (
              <Button variant="quiet" disabled={remove.isPending}
                onClick={() => { if (confirm('Remove this payment? Every business\'s share is reversed in its books.')) remove.mutate(p.id) }}>Remove</Button>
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
    account: initial.paying_financial_account_id ?? '', status: initial.status ?? 'active', notes: initial.notes ?? '',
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
      next_due_date: f.next_due_date || null, paying_financial_account_id: account, split_method: method,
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
                onClick={() => up({ category_code: k.code, name: !f.name || f.name === kindLabel(f.category_code) ? k.label : f.name })}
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
          <Field label="Next due"><Input type="date" value={f.next_due_date} onChange={(e) => up({ next_due_date: e.target.value })} /></Field>
          <Field label="Usually paid from">
            <Select value={f.account} onChange={(e) => up({ account: e.target.value })}
              options={[['', 'Choose when paying'], ...personalChoices, ...(accounts.data ?? []).filter((a) => a.is_active && !isAutoPersonal(a))
                .map((a) => [a.id, `${a.nickname}${a.mask ? ` ··${a.mask}` : ''}`] as const)]} />
          </Field>
        </div>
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

function PayBill({ bill, onClose }: { bill: SharedBill; onClose: () => void }) {
  const accounts = useFinancialAccounts()
  const entities = useEntities()
  const pay = usePaySharedBill()
  const [f, setF] = useState({
    amount: bill.typical_amount_minor ? toDecimal(BigInt(bill.typical_amount_minor)) : '',
    date: today(), account: bill.paying_financial_account_id ?? '', owner: '' as '' | 'contribution' | 'due_to_owner',
  })
  const [receipt, setReceipt] = useState<File | null>(null)
  const [problem, setProblem] = useState<unknown>(null)
  const [receiptError, setReceiptError] = useState<unknown>(null)
  const [saving, setSaving] = useState(false)
  const cents = tryCents(f.amount)
  const payer = isPersonalChoice(f.account) ? { ownership: 'personal' } : accounts.data?.find((a) => a.id === f.account)
  const personal = payer?.ownership === 'personal'
  const shares = cents ? sharesOf(cents, bill.shared_bill_members.map((m) => ({ entity_id: m.entity_id, weight: Number(m.weight) }))) : new Map<string, Cents>()
  const ename = (id: string) => entities.data?.find((e) => e.id === id)?.legal_name ?? ''

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!cents) return setProblem(new Error('Enter the amount paid, like 89.99'))
    setSaving(true); setProblem(null)
    try {
      const account = await resolvePayFrom(f.account, accounts.data ?? [])
      const { lines } = await pay.mutateAsync({ bill: bill.id, date: f.date, amountMinor: cents, account, ownerTreatment: personal ? f.owner || null : null })
      if (receipt) {
        try {
          for (const l of lines) await saveReceipt(l.entity_id, l.id, receipt, `Receipt: ${bill.name} ${f.date}`, f.date)
        } catch (err) { setSaving(false); return setReceiptError(err) }
      }
      onClose()
    } catch (err) { setProblem(err) } finally { setSaving(false) }
  }

  return (
    <Dialog open title={`Record payment: ${bill.name}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ReceiptPicker file={receipt} onFile={setReceipt} onGuess={(g) => setF((x) => ({ ...x, amount: g.total ?? x.amount, date: g.date ?? x.date }))} />
        <div className="grid grid-cols-3 gap-3">
          <Field label="Amount paid"><Input required autoFocus inputMode="decimal" className="tabular" placeholder="0.00" value={f.amount}
            onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
          <Field label="Date"><Input type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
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
            {[...bill.shared_bill_members].sort((a, b) => byBusinessName({ legal_name: ename(a.entity_id) }, { legal_name: ename(b.entity_id) })).map((m) => (
              <li key={m.entity_id} className="flex justify-between"><span>{ename(m.entity_id)}</span>
                <span className="tabular">{shares.has(m.entity_id) ? formatMoney(shares.get(m.entity_id)!) : '—'}</span></li>
            ))}
          </ul>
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
          <Button type="submit" disabled={saving || receiptError != null || (!!receipt && receipt.size > MAX_BYTES)}>{saving ? 'Saving…' : 'Save payment'}</Button>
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
    return <p className="mt-6 text-sm text-muted">Shares phone, internet, AI tools, utilities or rent with your other businesses? <Link className="text-accent underline" to="/shared-bills">Set up shared bills</Link>.</p>
  }
  return (
    <div className="mt-8">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-lg font-semibold">Shared bills</h2>
        <Link className="text-sm text-accent" to="/shared-bills">Manage shared bills</Link>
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

/** Dashboard strip: shared bills, what they usually cost, and the next ones due. */
export function SharedBillsSummary() {
  const bills = useSharedBills()
  const active = (bills.data ?? []).filter((b) => b.status === 'active')
  const monthly = sum(active.filter((b) => b.typical_amount_minor).map((b) => monthlyOf(BigInt(b.typical_amount_minor!), b.billing_frequency)))
  const due = active.filter((b) => b.next_due_date && b.next_due_date <= daysFromToday(7))
    .sort((a, b) => (a.next_due_date! < b.next_due_date! ? -1 : 1))
  if (bills.isLoading) return null
  return (
    <Link to="/shared-bills" className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-1 rounded-2xl border border-line bg-card px-5 py-4 transition hover:border-accent/40">
      <span className="font-medium">Shared bills and utilities</span>
      {active.length === 0
        ? <span className="text-sm text-muted">Phone, internet, AI tools, power, trash or rent shared by your businesses? Set them up once and record each payment in one step.</span>
        : <>
            <span className="text-sm text-muted">{active.length} active{monthly > 0n ? `, about ${formatMoney(monthly)} a month` : ''}</span>
            <span className={`text-sm ${due.length ? 'font-medium text-attention' : 'text-muted'}`}>
              {due.length ? `Due soon: ${due.map((b) => `${b.name} ${formatDate(b.next_due_date)}`).join(', ')}` : 'Nothing due this week'}
            </span>
          </>}
    </Link>
  )
}
