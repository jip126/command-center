import { useState } from 'react'
import { Link } from 'react-router-dom'
import { formatDate } from '../../lib/dates'
import { formatMoney, sum } from '../../lib/money'
import { Badge, Button, PageHeader, Table, Td } from '../../ui/kit'
import { useEntities } from '../entities/api'
import type { LegalEntity } from '../entities/types'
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

export function CashFlow() {
  const [span, setSpan] = useState(6)
  const months = lastMonths(span)
  const from = `${months[months.length - 1]}-01`
  const flow = useCashFlow(from)
  const entities = useEntities()
  const items = flow.data ?? []
  const t = totals(items)

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Cash flow"
        subtitle="Money in versus money out for each business. A management view, not a formal cash flow statement."
        actions={<div className="flex gap-1 rounded-xl bg-stone-100 p-1 text-sm">
          {[3, 6, 12].map((n) => (
            <button key={n} onClick={() => setSpan(n)} className={`rounded-lg px-3 py-1.5 ${span === n ? 'bg-card font-medium shadow-sm' : 'text-muted'}`}>{n} months</button>
          ))}
        </div>} />
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <Stat label="Money in" value={formatMoney(t.inn)} />
        <Stat label="Money out" value={formatMoney(t.out)} />
        <Stat label="Net" value={formatMoney(t.net)} tone={t.net < 0n ? 'attention' : 'good'} />
      </div>
      <p className="mb-6 text-sm text-muted">
        Money in comes from deposits in each business's bank accounts once they are linked (bank file import today, automatic connection later).
        Money out is every expense logged in the app plus withdrawals not yet sorted. Transfers between accounts, card payments and owner
        contributions or draws are never counted.
      </p>
      {flow.isLoading ? <p className="text-muted">Loading…</p> : (
        <div className="space-y-3">
          {(entities.data ?? []).map((e) => <BusinessFlow key={e.id} entity={e} items={items.filter((i) => i.entity_id === e.id)} months={months} />)}
        </div>
      )}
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

function BusinessFlow({ entity, items, months }: { entity: LegalEntity; items: CashFlowItem[]; months: string[] }) {
  const [open, setOpen] = useState(false)
  const accounts = useFinancialAccounts()
  const mark = useMarkTransaction()
  const linked = (accounts.data ?? []).some((a) => a.entity_id === entity.id && a.is_active && a.ownership === 'business'
    && ['checking', 'savings'].includes(a.account_type) && a.connection_status !== 'manual')
  const t = totals(items)
  const unsorted = items.filter((i) => i.status === 'unreviewed')
  const dupes = items.filter((i) => i.status === 'possible_duplicate')

  return (
    <div className="rounded-2xl border border-line bg-card shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
      <button className="flex w-full items-center gap-4 px-5 py-4 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`text-muted transition-transform ${open ? 'rotate-90' : ''}`}>›</span>
        <span className="flex-1 font-semibold">{entity.legal_name}</span>
        {(unsorted.length > 0 || dupes.length > 0) && <Badge tone="attention">{unsorted.length + dupes.length} to sort</Badge>}
        <span className="tabular hidden w-32 text-right text-sm sm:block"><span className="text-muted">In </span>{formatMoney(t.inn)}</span>
        <span className="tabular hidden w-32 text-right text-sm sm:block"><span className="text-muted">Out </span>{formatMoney(t.out)}</span>
        <span className={`tabular w-32 text-right text-sm font-medium ${t.net < 0n ? 'text-attention' : ''}`}>{formatMoney(t.net)}</span>
      </button>
      {open && (
        <div className="space-y-5 border-t border-line px-5 py-4">
          {!linked && (
            <div className="rounded-xl border border-attention/30 bg-attention-soft px-4 py-3 text-sm">
              <p className="font-medium text-attention">No bank account linked yet</p>
              <p className="mt-0.5 text-ink/80">Money in shows up once the business bank account is linked. For now, import its bank file under
                {' '}<Link className="text-accent underline" to={`/b/${entity.id}/accounts`}>Financial Accounts</Link>.</p>
            </div>
          )}
          <Table head={['Month', 'Money in', 'Money out', 'Net']}>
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
              <p className="mt-2 text-xs text-muted">If it is a different expense, categorize it under <Link className="text-accent" to={`/b/${entity.id}/expenses`}>Expenses, Needs review</Link>.</p>
            </div>
          )}
          {unsorted.length > 0 && (
            <p className="text-sm">
              {unsorted.length} bank transaction{unsorted.length === 1 ? ' is' : 's are'} counted but not yet sorted.{' '}
              <Link className="text-accent" to={`/b/${entity.id}/expenses`}>Sort them under Expenses</Link>.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
