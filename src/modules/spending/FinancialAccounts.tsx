import { useState, type FormEvent, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { formatDate } from '../../lib/dates'
import { formatMoney, parseMoney, sum, toDecimal } from '../../lib/money'
import { Badge, Button, Card, Dialog, ErrorNote, Field, Input, PageHeader, Select, TextArea } from '../../ui/kit'
import { useEntities } from '../entities/api'
import type { LegalEntity } from '../entities/types'
import {
  accountTypes, isDebt, useAccountGaps, useFinancialAccounts, useSaveFinancialAccount, useSetDebtStatus, type FinancialAccount,
} from './api'
import { ImportDialog } from './ImportDialog'

const gapLabels: Record<string, string> = {
  institution: 'bank or lender', last_digits: 'last digits', balance: 'balance', credit_limit: 'credit limit',
  original_amount: 'original amount', interest_rate: 'interest rate', payment_due_day: 'payment due day',
  minimum_payment: 'monthly payment',
}
const typeLabel = (t: string) => accountTypes.find(([k]) => k === t)?.[1] ?? t
const big = (n: number | null) => (n == null ? null : BigInt(n))
const pct = (bps: number | null) => (bps == null ? '' : `${toDecimal(BigInt(bps))}%`)

type Section = { key: string; title: string; types: string[]; addType: string; emptyTitle: string; emptyText: string; required: boolean }
const sections: Section[] = [
  { key: 'bank', title: 'Bank accounts', types: ['checking', 'savings'], addType: 'checking', required: true,
    emptyTitle: 'No business bank account yet', emptyText: 'Add the business checking account so business money stays separate.' },
  { key: 'cards', title: 'Credit cards', types: ['credit_card'], addType: 'credit_card', required: true,
    emptyTitle: 'No business credit card yet', emptyText: 'Add the business card, with its limit, rate and due date.' },
  { key: 'other', title: 'Payment processors and other', types: ['payment_processor', 'cash', 'other'], addType: 'payment_processor', required: false,
    emptyTitle: '', emptyText: '' },
]

export function FinancialAccounts() {
  const { businessId } = useParams()
  const accounts = useFinancialAccounts()
  const entities = useEntities()
  const gaps = useAccountGaps()
  const [editing, setEditing] = useState<Partial<FinancialAccount> | null>(null)
  const [importing, setImporting] = useState<FinancialAccount | null>(null)
  const active = (accounts.data ?? []).filter((a) => a.is_active)
  const gapOf = (id: string) => gaps.data?.find((g) => g.id === id)?.missing ?? []
  const shown = (entities.data ?? []).filter((e) => !businessId || e.id === businessId)
  const personal = active.filter((a) => a.ownership === 'personal')
  const props = { gapOf, onEdit: setEditing, onImport: setImporting }
  // One business card (held by one business) is shared by all of them.
  const sharedCard = active.find((a) => a.ownership === 'business' && a.account_type === 'credit_card')
  const holderName = entities.data?.find((e) => e.id === sharedCard?.entity_id)?.legal_name ?? ''

  const cash = sum(active.filter((a) => a.ownership === 'business' && !isDebt(a.account_type)).map((a) => big(a.current_balance_minor) ?? 0n))
  const debt = sum(active.filter((a) => a.ownership === 'business' && isDebt(a.account_type)).map((a) => big(a.current_balance_minor) ?? 0n))

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Financial accounts"
        subtitle="Each business has its own accounts. Only the last digits of account numbers are stored."
        actions={<Button onClick={() => setEditing({ entity_id: businessId ?? null, ownership: 'business', account_type: 'checking' })}>Add account</Button>} />
      {!businessId && (
        <div className="mb-6 grid gap-4 sm:grid-cols-3">
          <Stat label="Business cash and balances" value={formatMoney(cash)} />
          <Stat label="Business debt owed" value={formatMoney(debt)} tone={debt > 0n ? 'attention' : 'good'} />
          <Stat label="Businesses with no debt" value={`${shown.filter((e) => e.debt_status === 'none').length} of ${shown.length}`} />
        </div>
      )}
      {accounts.isLoading ? <p className="text-muted">Loading…</p> : (
        <div className={businessId ? "space-y-8" : "space-y-3"}>
          {shown.map((e) => (
            <BusinessAccounts key={e.id} entity={e} accounts={active.filter((a) => a.entity_id === e.id)} showName={!businessId}
              sharedCard={sharedCard ? { card: sharedCard, holder: holderName } : undefined} {...props} />
          ))}
          {!businessId && personal.length > 0 && (
            <Card title="Personal accounts used for business costs">
              <AccountRows accounts={personal} {...props} />
            </Card>
          )}
        </div>
      )}
      {editing && <AccountForm initial={editing} onClose={() => setEditing(null)} />}
      {importing && <ImportDialog account={importing} onClose={() => setImporting(null)} />}
    </div>
  )
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'good' | 'attention' }) {
  return (
    <div className="rounded-2xl border border-line bg-card p-5">
      <p className="text-sm text-muted">{label}</p>
      <p className={`tabular mt-1 text-2xl font-semibold ${tone === 'attention' ? 'text-attention' : ''}`}>{value}</p>
    </div>
  )
}

type RowProps = { gapOf: (id: string) => string[]; onEdit: (a: Partial<FinancialAccount>) => void; onImport: (a: FinancialAccount) => void }

function BusinessAccounts({ entity, accounts, showName, sharedCard, ...props }: RowProps & {
  entity: LegalEntity; accounts: FinancialAccount[]; showName: boolean; sharedCard?: { card: FinancialAccount; holder: string }
}) {
  const setDebt = useSetDebtStatus()
  const debts = accounts.filter((a) => a.account_type === 'loan' || a.account_type === 'line_of_credit')
  const add = (type: string) => props.onEdit({ entity_id: entity.id, ownership: 'business', account_type: type })
  const covered = (s: Section) => s.key === 'cards' && !!sharedCard
  const needs = sections.filter((s) => s.required && !covered(s) && !accounts.some((a) => s.types.includes(a.account_type))).length
    + (entity.debt_status === 'unknown' && debts.length === 0 ? 1 : 0)
    + accounts.filter((a) => props.gapOf(a.id).length > 0).length

  const [open, setOpen] = useState(!showName)
  const cash = sum(accounts.filter((a) => !isDebt(a.account_type)).map((a) => big(a.current_balance_minor) ?? 0n))
  const owed = sum(accounts.filter((a) => isDebt(a.account_type)).map((a) => big(a.current_balance_minor) ?? 0n))

  return (
    <section className={showName ? 'rounded-2xl border border-line bg-card' : ''}>
      {showName && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
          className="flex w-full items-center gap-3 px-5 py-4 text-left hover:bg-page rounded-2xl">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden
            className={`shrink-0 text-muted transition-transform ${open ? 'rotate-90' : ''}`}><path d="m9 18 6-6-6-6" /></svg>
          <span className="flex-1 text-lg font-semibold">{entity.legal_name}</span>
          <span className="hidden text-sm text-muted sm:inline">{accounts.length} account{accounts.length === 1 ? '' : 's'}</span>
          <span className="tabular hidden text-sm sm:inline">Cash {formatMoney(cash)}</span>
          <span className="tabular hidden text-sm sm:inline">{entity.debt_status === 'none' && owed === 0n ? 'No debt' : `Debt ${formatMoney(owed)}`}</span>
          {needs > 0 ? <Badge tone="attention">{needs} to fill in</Badge> : <Badge tone="good">Complete</Badge>}
        </button>
      )}
      {open && <div className={showName ? 'border-t border-line p-5' : ''}>
        {showName && <div className="mb-3 text-right"><Link className="text-sm text-accent" to={`/b/${entity.id}/accounts`}>Open this business</Link></div>}
      <div className="grid gap-4 lg:grid-cols-2">
        {sections.map((s) => {
          const list = accounts.filter((a) => s.types.includes(a.account_type))
          if (!s.required && list.length === 0) return null
          return (
            <Card key={s.key} title={s.title} actions={<Button variant="quiet" onClick={() => add(s.addType)}>Add</Button>}>
              {list.length === 0 && covered(s) && sharedCard
                ? <p className="mt-1 text-sm text-muted">
                    Uses the shared business card, {sharedCard.card.nickname}{sharedCard.card.mask && ` ··${sharedCard.card.mask}`} ({sharedCard.holder}).
                    Its purchases are assigned under <Link className="text-accent" to="/pattin-holdings">Pattin Holdings</Link>.
                  </p>
                : list.length === 0
                ? <Callout title={s.emptyTitle} text={s.emptyText} action={<Button variant="secondary" onClick={() => add(s.addType)}>Add {s.title.toLowerCase().replace(/s$/, '')}</Button>} />
                : <>
                    <AccountRows accounts={list} {...props} />
                    {s.key === 'cards' && <p className="mt-2 text-xs text-muted">Shared by every business. Assign its purchases under{' '}
                      <Link className="text-accent" to="/pattin-holdings">Pattin Holdings</Link>.</p>}
                  </>}
            </Card>
          )
        })}
        <Card title="Loans and lines of credit" actions={<Button variant="quiet" onClick={() => add('line_of_credit')}>Add</Button>}>
          {debts.length > 0 && <AccountRows accounts={debts} {...props} />}
          <label className={`flex items-start gap-2 text-sm ${debts.length ? 'mt-4 border-t border-line pt-4' : ''}`}>
            <input type="checkbox" className="mt-1" checked={entity.debt_status === 'none'} disabled={setDebt.isPending}
              onChange={(ev) => setDebt.mutate({ entity: entity.id, status: ev.target.checked ? 'none' : debts.length ? 'has_debt' : 'unknown' })} />
            <span>No outstanding debt for this business
              {entity.debt_status === 'none' && entity.debt_status_confirmed_at &&
                <span className="block text-muted">Confirmed {formatDate(entity.debt_status_confirmed_at.slice(0, 10))}</span>}
            </span>
          </label>
          {entity.debt_status === 'unknown' && debts.length === 0 && (
            <Callout title="Add the debt" text="Add each loan and line of credit so it can be tracked to payoff, or tick the box above if there is none." />
          )}
          <ErrorNote error={setDebt.error} />
        </Card>
      </div>
      </div>}
    </section>
  )
}

function Callout({ title, text, action }: { title: string; text: string; action?: ReactNode }) {
  return (
    <div className="mt-2 rounded-xl border border-attention/30 bg-attention-soft px-4 py-3 text-sm">
      <p className="font-medium text-attention">{title}</p>
      <p className="mt-0.5 text-ink/80">{text}</p>
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}

function AccountRows({ accounts, gapOf, onEdit, onImport }: RowProps & { accounts: FinancialAccount[] }) {
  return (
    <ul className="divide-y divide-line">
      {accounts.map((a) => {
        const missing = gapOf(a.id)
        const balance = big(a.current_balance_minor)
        const limit = big(a.credit_limit_minor)
        return (
          <li key={a.id} className="py-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <button className="text-left font-medium hover:text-accent" onClick={() => onEdit(a)}>{a.nickname}</button>
                {a.mask && <span className="text-muted"> ··{a.mask}</span>}
                <div className="text-xs text-muted">{[typeLabel(a.account_type), a.institution].filter(Boolean).join(' · ')}</div>
              </div>
              <div className="text-right">
                <div className="tabular font-medium">{balance == null ? '—' : formatMoney(balance, a.currency)}</div>
                <div className="text-xs text-muted">{isDebt(a.account_type) ? 'owed' : 'balance'}{a.balance_as_of && ` · ${formatDate(a.balance_as_of)}`}</div>
              </div>
            </div>
            {isDebt(a.account_type) && (
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                {limit != null && <span>Limit {formatMoney(limit)}{balance != null && limit > 0n && ` · ${((balance * 100n) / limit).toString()}% used`}</span>}
                {a.original_amount_minor != null && <span>Original {formatMoney(BigInt(a.original_amount_minor))}</span>}
                {a.interest_rate_bps != null && <span>{pct(a.interest_rate_bps)} APR</span>}
                {a.minimum_payment_minor != null && <span>{formatMoney(BigInt(a.minimum_payment_minor))}/mo</span>}
                {a.payment_due_day != null && <span>Due on day {a.payment_due_day}</span>}
                {a.maturity_date && <span>Pays off {formatDate(a.maturity_date)}</span>}
              </div>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {missing.length > 0 && (
                <button onClick={() => onEdit(a)} className="text-left">
                  <Badge tone="attention">Needs {missing.map((m) => gapLabels[m] ?? m).join(', ')}</Badge>
                </button>
              )}
              <Button variant="quiet" onClick={() => onImport(a)}>Import CSV</Button>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

const moneyText = (n: number | null | undefined) => (n == null ? '' : toDecimal(BigInt(n)))

function AccountForm({ initial, onClose }: { initial: Partial<FinancialAccount>; onClose: () => void }) {
  const entities = useEntities()
  const save = useSaveFinancialAccount()
  const [f, setF] = useState({
    owner: initial.ownership === 'personal' ? 'personal' : initial.entity_id ?? '',
    nickname: initial.nickname ?? '', institution: initial.institution ?? '', account_type: initial.account_type ?? 'checking',
    mask: initial.mask ?? '', balance: moneyText(initial.current_balance_minor), balance_as_of: initial.balance_as_of ?? '',
    credit_limit: moneyText(initial.credit_limit_minor), original_amount: moneyText(initial.original_amount_minor),
    rate: initial.interest_rate_bps == null ? '' : toDecimal(BigInt(initial.interest_rate_bps)),
    minimum: moneyText(initial.minimum_payment_minor), due_day: initial.payment_due_day?.toString() ?? '',
    maturity_date: initial.maturity_date ?? '', lender_contact: initial.lender_contact ?? '', notes: initial.notes ?? '',
  })
  const [problem, setProblem] = useState('')
  const up = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }))
  const debt = isDebt(f.account_type)
  const revolving = f.account_type === 'credit_card' || f.account_type === 'line_of_credit'
  const editingExisting = !!initial.id

  function money(label: string, v: string): string | null {
    if (!v.trim()) return null
    const c = parseMoney(v)
    if (c < 0n) throw new Error(`${label} can't be negative`)
    return c.toString()
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setProblem('')
    let values: Partial<FinancialAccount>
    try {
      const personal = f.owner === 'personal'
      const due = f.due_day.trim() ? Number.parseInt(f.due_day, 10) : null
      if (due != null && !(due >= 1 && due <= 31)) throw new Error('Payment due day must be between 1 and 31')
      values = {
        nickname: f.nickname.trim(), institution: f.institution.trim() || null, mask: f.mask.trim() || null,
        current_balance_minor: money('Balance', f.balance) as unknown as number,
        balance_as_of: f.balance.trim() ? f.balance_as_of || new Date().toLocaleDateString('en-CA') : null,
        notes: f.notes.trim() || null,
        credit_limit_minor: (debt && revolving ? money('Credit limit', f.credit_limit) : null) as unknown as number,
        original_amount_minor: (f.account_type === 'loan' ? money('Original amount', f.original_amount) : null) as unknown as number,
        interest_rate_bps: debt && f.rate.trim() ? Number(money('Interest rate', f.rate.replace('%', ''))) : null,
        minimum_payment_minor: (debt ? money('Monthly payment', f.minimum) : null) as unknown as number,
        payment_due_day: debt ? due : null,
        maturity_date: f.account_type === 'loan' ? f.maturity_date || null : null,
        lender_contact: debt ? f.lender_contact.trim() || null : null,
        ...(editingExisting ? {} : {
          entity_id: personal ? null : f.owner, ownership: personal ? 'personal' as const : 'business' as const, account_type: f.account_type,
        }),
      }
    } catch (err) {
      return setProblem(err instanceof Error ? err.message : 'Check the amounts')
    }
    await save.mutateAsync(editingExisting ? { id: initial.id, ...values } : values)
    onClose()
  }

  async function close() {
    if (!initial.id || !confirm('Close this account? It is hidden from lists. Its history is kept.')) return
    await save.mutateAsync({ id: initial.id, is_active: false, closed_on: new Date().toLocaleDateString('en-CA') })
    onClose()
  }

  return (
    <Dialog open title={editingExisting ? initial.nickname ?? 'Edit account' : 'Add a financial account'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {!editingExisting && (
          <div className="grid grid-cols-2 gap-4">
            <Field label="Belongs to">
              <Select required value={f.owner} onChange={(e) => up({ owner: e.target.value })}
                options={[['', 'Choose…'], ...(entities.data ?? []).map((x) => [x.id, x.legal_name] as const), ['personal', 'Personal (mine)']]} />
            </Field>
            <Field label="Type"><Select options={accountTypes} value={f.account_type} onChange={(e) => up({ account_type: e.target.value })} /></Field>
          </div>
        )}
        <div className="grid grid-cols-2 gap-4">
          <Field label="Nickname"><Input required placeholder={debt ? 'e.g. Chase line of credit' : 'e.g. Business checking'} value={f.nickname} onChange={(e) => up({ nickname: e.target.value })} /></Field>
          <Field label={debt ? 'Lender' : 'Bank or institution'}><Input value={f.institution} onChange={(e) => up({ institution: e.target.value })} /></Field>
          <Field label="Last 4 digits"><Input inputMode="numeric" pattern="[0-9]{2,4}" maxLength={4} value={f.mask} onChange={(e) => up({ mask: e.target.value })} /></Field>
          <Field label={debt ? 'Balance owed' : 'Current balance'}>
            <Input inputMode="decimal" className="tabular" placeholder="0.00" value={f.balance} onChange={(e) => up({ balance: e.target.value })} />
          </Field>
        </div>
        {debt && (
          <div className="rounded-xl bg-page p-4">
            <p className="mb-3 text-sm font-medium">Payoff details</p>
            <div className="grid grid-cols-2 gap-4">
              {revolving
                ? <Field label="Credit limit"><Input inputMode="decimal" className="tabular" value={f.credit_limit} onChange={(e) => up({ credit_limit: e.target.value })} /></Field>
                : <Field label="Original amount"><Input inputMode="decimal" className="tabular" value={f.original_amount} onChange={(e) => up({ original_amount: e.target.value })} /></Field>}
              <Field label="Interest rate (APR %)"><Input inputMode="decimal" className="tabular" placeholder="e.g. 11.99" value={f.rate} onChange={(e) => up({ rate: e.target.value })} /></Field>
              <Field label={revolving ? 'Minimum payment' : 'Monthly payment'}><Input inputMode="decimal" className="tabular" value={f.minimum} onChange={(e) => up({ minimum: e.target.value })} /></Field>
              <Field label="Payment due day"><Input inputMode="numeric" placeholder="1–31" value={f.due_day} onChange={(e) => up({ due_day: e.target.value })} /></Field>
              {f.account_type === 'loan' && (
                <Field label="Final payment date"><Input type="date" value={f.maturity_date} onChange={(e) => up({ maturity_date: e.target.value })} /></Field>
              )}
              <Field label="Lender contact"><Input placeholder="Phone or website" value={f.lender_contact} onChange={(e) => up({ lender_contact: e.target.value })} /></Field>
            </div>
          </div>
        )}
        <Field label="Notes"><TextArea value={f.notes} onChange={(e) => up({ notes: e.target.value })} /></Field>
        {problem && <p className="text-sm text-problem">{problem}</p>}
        <ErrorNote error={save.error} />
        <div className="flex items-center justify-between">
          {editingExisting ? <Button type="button" variant="quiet" onClick={() => void close()}>Close account</Button> : <span />}
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{editingExisting ? 'Save' : 'Add account'}</Button>
          </div>
        </div>
      </form>
    </Dialog>
  )
}
