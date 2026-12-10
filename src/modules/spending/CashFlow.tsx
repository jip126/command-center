import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { formatDate } from '../../lib/dates'
import { formatMoney, sum } from '../../lib/money'
import { Button, PageHeader, Table, Td } from '../../ui/kit'
import { Expenses } from './Expenses'
import { MileageLog } from './VehicleTrip'
import { useCashFlow, useFinancialAccounts, useMarkTransaction, type CashFlowItem } from './api'

const amt = (i: CashFlowItem) => BigInt(i.amount_minor)
const counts = (i: CashFlowItem) => i.status !== 'possible_duplicate'
const totals = (items: CashFlowItem[]) => {
  const inn = sum(items.filter((i) => i.direction === 'in' && counts(i)).map(amt))
  const out = sum(items.filter((i) => i.direction === 'out' && counts(i)).map(amt))
  return { inn, out, net: inn - out }
}
const monthLabel = (m: string) => new Date(`${m}-15`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })

function lastMonths(n: number) {
  const d = new Date()
  return Array.from({ length: n }, (_, k) => {
    const x = new Date(d.getFullYear(), d.getMonth() - k, 1)
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`
  })
}

/** A business's Cash Flow tab: money in versus money out, then its expenses. */
export function CashFlow() {
  const { businessId = '' } = useParams()
  const [span, setSpan] = useState(6)
  const months = lastMonths(span)
  const from = `${months[months.length - 1]}-01`
  const flow = useCashFlow(from)
  const items = (flow.data ?? []).filter((i) => i.entity_id === businessId)
  const t = totals(items)

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Cash flow"
        subtitle="Revenue versus expenses for this business. A management view, not a formal cash flow statement."
        actions={<div className="flex gap-1 rounded-xl bg-stone-100 p-1 text-sm">
          {[3, 6, 12].map((n) => (
            <button key={n} onClick={() => setSpan(n)} className={`rounded-lg px-3 py-1.5 ${span === n ? 'bg-card font-medium shadow-sm' : 'text-muted'}`}>{n} months</button>
          ))}
        </div>} />
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <Stat label="Revenue (money in)" value={formatMoney(t.inn)} />
        <Stat label="Expenses (money out)" value={formatMoney(t.out)} />
        <Stat label="Net" value={formatMoney(t.net)} tone={t.net < 0n ? 'attention' : 'good'} />
      </div>
      {flow.isLoading ? <p className="text-muted">Loading…</p> : <FlowDetail entityId={businessId} items={items} months={months} />}
      <p className="mt-4 text-xs text-muted">
        Revenue is deposits into this business's bank accounts once they are linked (bank file import today, automatic connection later).
        Expenses are everything logged in the app plus bank withdrawals not yet sorted. Transfers between accounts, card payments and
        owner contributions or draws are never counted.
      </p>
      <div className="mt-10"><Expenses /></div>
      <div className="mt-6"><MileageLog entityId={businessId} /></div>
    </div>
  )
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'good' | 'attention' }) {
  return (
    <div className="rounded-2xl border border-line bg-card p-5">
      <p className="text-sm text-muted">{label}</p>
      <p className={`tabular mt-1 text-2xl font-semibold ${tone === 'attention' ? 'text-attention' : tone === 'good' ? 'text-good' : ''}`}>{value}</p>
    </div>
  )
}

function FlowDetail({ entityId, items, months }: { entityId: string; items: CashFlowItem[]; months: string[] }) {
  const accounts = useFinancialAccounts()
  const mark = useMarkTransaction()
  const linked = (accounts.data ?? []).some((a) => a.entity_id === entityId && a.is_active && a.ownership === 'business'
    && ['checking', 'savings'].includes(a.account_type) && a.connection_status !== 'manual')
  const unsorted = items.filter((i) => i.status === 'unreviewed')
  const dupes = items.filter((i) => i.status === 'possible_duplicate')
  const entity = { id: entityId }

  return (
    <div className="rounded-2xl border border-line bg-card shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="space-y-5 px-5 py-4">
          {!linked && (
            <div className="rounded-xl border border-attention/30 bg-attention-soft px-4 py-3 text-sm">
              <p className="font-medium text-attention">No bank account linked yet</p>
              <p className="mt-0.5 text-ink/80">Revenue shows up once the business bank account is linked. For now, import its bank file under
                {' '}<Link className="text-accent underline" to={`/b/${entity.id}/accounts`}>Financial Accounts</Link>.</p>
            </div>
          )}
          <Table head={['Month', 'Revenue', 'Expenses', 'Net']}>
            {months.map((m) => {
              const mt = totals(items.filter((i) => i.item_date.startsWith(m)))
              return (
                <tr key={m}>
                  <Td>{monthLabel(m)}</Td>
                  <Td className="tabular">{formatMoney(mt.inn)}</Td>
                  <Td className="tabular">{formatMoney(mt.out)}</Td>
                  <Td className={`tabular font-medium ${mt.net < 0n ? 'text-attention' : ''}`}>{formatMoney(mt.net)}</Td>
                </tr>
              )
            })}
          </Table>
          {dupes.length > 0 && (
            <div>
              <p className="mb-1 text-sm font-medium">Possible duplicates, not counted</p>
              <p className="mb-2 text-xs text-muted">These bank withdrawals match an expense you already logged by hand (same account and amount, within 5 days).</p>
              <Table head={['Date', 'Bank description', 'Amount', '']}>
                {dupes.map((i) => (
                  <tr key={i.source_transaction_id}>
                    <Td>{formatDate(i.item_date)}</Td><Td>{i.label}</Td><Td className="tabular">{formatMoney(amt(i))}</Td>
                    <Td className="text-right">
                      <Button variant="secondary" disabled={mark.isPending}
                        onClick={() => mark.mutate({ id: i.source_transaction_id!, review_status: 'ignored' })}>Same expense, hide it</Button>
                    </Td>
                  </tr>
                ))}
              </Table>
              <p className="mt-2 text-xs text-muted">If it is a different expense, categorize it under Needs review in the Expenses section below.</p>
            </div>
          )}
          {unsorted.length > 0 && (
            <p className="text-sm">
              {unsorted.length} bank transaction{unsorted.length === 1 ? ' is' : 's are'} counted but not yet sorted.{' '}
              Sort them under Needs review in the Expenses section below.
            </p>
          )}
        </div>
    </div>
  )
}
