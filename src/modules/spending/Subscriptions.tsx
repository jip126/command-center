import { Products } from './Products'
import { useState, type FormEvent } from 'react'
import { useParams } from 'react-router-dom'
import { daysFromToday, formatDate } from '../../lib/dates'
import { formatMoney, parseMoney, sum } from '../../lib/money'
import { Badge, Button, Card, Dialog, ErrorNote, Field, Input, PageHeader, Select, Table, Td, TextArea } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { AllocationDialog } from './AllocationDialog'
import { Subscribers } from './Subscribers'
import { BusinessSharedBills } from './SharedBills'
import { useFinancialAccounts, useLedgerAccounts, useProducts, useSaveSubscription, useSubscriptions, type Subscription } from './api'

const frequencies = [['monthly', 'Monthly'], ['annual', 'Yearly'], ['quarterly', 'Quarterly'], ['weekly', 'Weekly'], ['other', 'Other']] as const
const statuses = [['active', 'Active'], ['trial', 'Trial'], ['paused', 'Paused'], ['cancelled', 'Cancelled']] as const
const tone = { active: 'good', trial: 'attention', paused: 'neutral', cancelled: 'neutral' } as const

/** Monthly equivalent in whole cents, using integer math only. */
function monthly(s: Subscription): bigint {
  const a = BigInt(s.amount_minor)
  switch (s.billing_frequency) {
    case 'annual': return a / 12n
    case 'quarterly': return a / 3n
    case 'weekly': return (a * 52n) / 12n
    default: return a
  }
}

export function Subscriptions() {
  const { businessId } = useParams()
  const [tab, setTab] = useState<'paid' | 'subscribers' | 'products'>(() => (location.hash === '#products' ? 'products' : 'paid'))
  const tabs = [['paid', 'Paid by the business'], ['subscribers', 'Our subscribers'], ...(businessId ? [['products', 'Products'] as const] : [])] as const
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Subscriptions" subtitle="What the business pays for, and who subscribes to the business's products." />
      <div className="mb-5 flex w-fit gap-1 rounded-xl bg-stone-100 p-1 text-sm">
        {tabs.map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`rounded-lg px-4 py-1.5 ${tab === k ? 'bg-card font-medium shadow-sm' : 'text-muted'}`}>{label}</button>
        ))}
      </div>
      {tab === 'paid' ? <PaidSubscriptions /> : tab === 'subscribers' ? <Subscribers /> : <Products />}
    </div>
  )
}

function PaidSubscriptions() {
  const { businessId } = useParams()
  const subs = useSubscriptions(businessId)
  const entities = useEntities()
  const accounts = useFinancialAccounts()
  const [editing, setEditing] = useState<Partial<Subscription> | null>(null)
  const [splitting, setSplitting] = useState<Subscription | null>(null)
  const list = subs.data ?? []
  const live = list.filter((s) => s.status === 'active' || s.status === 'trial')
  const ename = (id: string) => entities.data?.find((e) => e.id === id)?.legal_name ?? ''
  const horizon = daysFromToday(14)
  const soon = (d: string | null) => !!d && d <= horizon

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <p className="text-sm text-muted">{live.length} active, about {formatMoney(sum(live.map(monthly)))} a month</p>
        <Button onClick={() => setEditing({ entity_id: businessId, billing_frequency: 'monthly', status: 'active' })}>Add subscription</Button>
      </div>
      <Card>
        <Table head={['Vendor', ...(businessId ? [] : ['Business']), 'Amount', 'Renews', 'Paid from', 'Status', '']}
          empty={subs.isLoading ? 'Loading…' : list.length === 0 ? 'No subscriptions yet. Add software, hosting and memberships so renewals never surprise you.' : undefined}>
          {list.map((s) => (
            <tr key={s.id}>
              <Td><span className="font-medium">{s.vendor}</span>{s.service && <div className="text-xs text-muted">{s.service}</div>}</Td>
              {!businessId && <Td>{ename(s.entity_id)}</Td>}
              <Td className="tabular whitespace-nowrap">{formatMoney(BigInt(s.amount_minor), s.currency)}
                <span className="text-muted"> / {frequencies.find(([k]) => k === s.billing_frequency)?.[1].toLowerCase()}</span></Td>
              <Td className={soon(s.next_renewal_date) && s.status !== 'cancelled' ? 'text-attention font-medium' : ''}>
                {s.next_renewal_date ? formatDate(s.next_renewal_date) : '—'}</Td>
              <Td className="text-muted">{accounts.data?.find((a) => a.id === s.paying_financial_account_id)?.nickname ?? '—'}</Td>
              <Td><Badge tone={tone[s.status as keyof typeof tone] ?? 'neutral'}>{statuses.find(([k]) => k === s.status)?.[1]}</Badge></Td>
              <Td className="whitespace-nowrap text-right">
                <Button variant="quiet" onClick={() => setSplitting(s)}>Split</Button>
                <Button variant="quiet" onClick={() => setEditing(s)}>Edit</Button>
              </Td>
            </tr>
          ))}
        </Table>
      </Card>
      {editing && <SubscriptionForm initial={editing} onClose={() => setEditing(null)} />}
      {businessId && <BusinessSharedBills entityId={businessId} />}
      {splitting && <AllocationDialog subscription={splitting.id} total={BigInt(splitting.amount_minor)} onClose={() => setSplitting(null)} />}
    </div>
  )
}

function SubscriptionForm({ initial, onClose }: { initial: Partial<Subscription>; onClose: () => void }) {
  const entities = useEntities()
  const accounts = useFinancialAccounts()
  const ledger = useLedgerAccounts()
  const products = useProducts()
  const save = useSaveSubscription()
  const [f, setF] = useState({
    ...initial,
    amount: initial.amount_minor != null ? formatMoney(BigInt(initial.amount_minor)).replace('$', '') : '',
  })
  const [amountError, setAmountError] = useState('')
  const up = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }))
  const entity = f.entity_id ?? ''

  async function submit(e: FormEvent) {
    e.preventDefault()
    let cents: bigint
    try {
      cents = parseMoney(f.amount)
      if (cents <= 0n) throw new Error()
    } catch {
      return setAmountError('Enter the amount per billing period, like 12.00')
    }
    const { amount: _amount, ...rest } = f
    void _amount
    await save.mutateAsync({
      ...rest,
      vendor: (f.vendor ?? '').trim(), service: f.service?.trim() || null, amount_minor: cents.toString() as unknown as number,
      next_renewal_date: f.next_renewal_date || null, paying_financial_account_id: f.paying_financial_account_id || null,
      product_id: f.product_id || null, expense_account_id: f.expense_account_id || null, notes: f.notes?.trim() || null,
    })
    onClose()
  }

  return (
    <Dialog open title={initial.id ? 'Edit subscription' : 'Add subscription'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Business">
          <Select required value={entity} onChange={(e) => up({ entity_id: e.target.value, product_id: null, expense_account_id: null })}
            options={[['', 'Choose business'], ...(entities.data ?? []).map((x) => [x.id, x.legal_name] as const)]} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Vendor"><Input required value={f.vendor ?? ''} onChange={(e) => up({ vendor: e.target.value })} placeholder="e.g. GitHub" /></Field>
          <Field label="Plan or service"><Input value={f.service ?? ''} onChange={(e) => up({ service: e.target.value })} /></Field>
          <Field label="Amount">
            <Input required inputMode="decimal" className="tabular" value={f.amount} onChange={(e) => { up({ amount: e.target.value }); setAmountError('') }} />
          </Field>
          <Field label="Billed"><Select value={f.billing_frequency ?? 'monthly'} onChange={(e) => up({ billing_frequency: e.target.value })} options={frequencies} /></Field>
          <Field label="Next renewal"><Input type="date" value={f.next_renewal_date ?? ''} onChange={(e) => up({ next_renewal_date: e.target.value })} /></Field>
          <Field label="Status"><Select value={f.status ?? 'active'} onChange={(e) => up({ status: e.target.value })} options={statuses} /></Field>
        </div>
        {amountError && <p className="text-sm text-problem">{amountError}</p>}
        <Field label="Paid from">
          <Select value={f.paying_financial_account_id ?? ''} onChange={(e) => up({ paying_financial_account_id: e.target.value })}
            options={[['', 'Not set'], ...(accounts.data ?? []).map((a) => [a.id, `${a.nickname}${a.mask ? ` ··${a.mask}` : ''}`] as const)]} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Category">
            <Select value={f.expense_account_id ?? ''} onChange={(e) => up({ expense_account_id: e.target.value })}
              options={[['', 'Not set'], ...(ledger.data ?? []).filter((a) => a.entity_id === entity && a.account_type === 'expense')
                .map((a) => [a.id, a.name] as const)]} />
          </Field>
          <Field label="Product">
            <Select value={f.product_id ?? ''} onChange={(e) => up({ product_id: e.target.value })}
              options={[['', 'None'], ...(products.data ?? []).filter((p) => p.entity_id === entity).map((p) => [p.id, p.name] as const)]} />
          </Field>
        </div>
        <Field label="Notes"><TextArea value={f.notes ?? ''} onChange={(e) => up({ notes: e.target.value })} /></Field>
        <ErrorNote error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
        </div>
      </form>
    </Dialog>
  )
}
