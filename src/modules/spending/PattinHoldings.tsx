import { useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { formatDate, today } from '../../lib/dates'
import { formatMoney, parseMoney, sum } from '../../lib/money'
import { db } from '../../lib/supabase'
import { Badge, Button, Card, Dialog, DialogFooter, ErrorNote, Field, Input, PageHeader, Select, Table, Td } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { byBusinessName, notYetFormed } from '../entities/types'
import { BusinessPicker } from './BusinessPicker'
import {
  routeCardPurchase, useAddCardPurchase, useCardPurchases, useExpenses, useFinancialAccounts, useLedgerAccounts,
  useMarkTransaction, useVoidExpense, type CardPurchase, type FinancialAccount, type Txn,
} from './api'
import { ImportDialog } from './ImportDialog'

export const SHARED_NAME = 'Pattin Holdings'
const SHARED = 'shared'

/** Shared costs across every business, and the inbox for purchases on the shared business card. */
export function PattinHoldings() {
  const purchases = useCardPurchases()
  const waiting = (purchases.data ?? []).filter((p) => p.review_status === 'unreviewed').length
  const [tab, setTab] = useState<'route' | 'shared'>(waiting > 0 || purchases.isLoading ? 'route' : 'shared')

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title={SHARED_NAME}
        subtitle="Costs shared by every business, and purchases on the business credit card waiting to be assigned." />
      <div className="mb-4 flex w-fit gap-1 rounded-xl bg-stone-100 p-1 text-sm">
        {([['route', 'Card purchases'], ['shared', 'Shared expenses']] as const).map(([k, label]) => (
          <button key={k} type="button" onClick={() => setTab(k)}
            className={`rounded-lg px-4 py-1.5 ${tab === k ? 'bg-card font-medium shadow-sm' : 'text-muted'}`}>
            {label} {k === 'route' && waiting > 0 && <Badge tone="attention">{waiting}</Badge>}
          </button>
        ))}
      </div>
      {tab === 'route' ? <CardInbox onDone={() => setTab('shared')} /> : <SharedRegister />}
    </div>
  )
}

// target: SHARED (every business formed by the purchase date), SEVERAL (the ids picked) or one business id.
type Choice = { target: string; code: string; keep?: boolean; ids?: string[] }
const SEVERAL = 'several'

function CardInbox({ onDone }: { onDone: () => void }) {
  const purchases = useCardPurchases()
  const accounts = useFinancialAccounts()
  const entities = useEntities()
  const ledger = useLedgerAccounts()
  const qc = useQueryClient()
  const mark = useMarkTransaction()
  const [choices, setChoices] = useState<Record<string, Choice>>({})
  const [adding, setAdding] = useState(false)
  const [importing, setImporting] = useState<FinancialAccount | null>(null)
  const [pickCard, setPickCard] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ shared: number; business: number; failed: { label: string; message: string }[] } | null>(null)
  const [choosing, setChoosing] = useState<CardPurchase | null>(null)
  const [several, setSeveral] = useState<string[]>([])

  const cards = (accounts.data ?? []).filter((a) => a.is_active && a.ownership === 'business' && a.account_type === 'credit_card')
  const rows = (purchases.data ?? []).filter((p) => p.review_status === 'unreviewed')
  const active = (entities.data ?? []).filter((e) => e.stage !== 'closed' && e.stage !== 'closing')
  const name = (id: string | null) => entities.data?.find((e) => e.id === id)?.legal_name ?? ''
  // Every business has the same chart of accounts, so categories are chosen by code.
  const categories = useMemo(() => {
    const first = entities.data?.[0]?.id
    return (ledger.data ?? []).filter((a) => a.entity_id === first && a.account_type === 'expense' && a.code !== '7040')
  }, [ledger.data, entities.data])
  const choiceOf = (p: CardPurchase): Choice => choices[p.id] ?? { target: SHARED, code: p.suggested_code ?? '' }
  const set = (p: CardPurchase, patch: Partial<Choice>) => setChoices({ ...choices, [p.id]: { ...choiceOf(p), ...patch } })

  // A possible duplicate waits until you say whether it is the same purchase.
  const held = (p: CardPurchase) => p.possible_duplicate && !choiceOf(p).keep
  const ready = rows.filter((p) => choiceOf(p).code && !held(p))
  const missing = rows.filter((p) => !choiceOf(p).code && !held(p)).length
  const dupes = rows.filter(held).length
  const isShared = (c: Choice) => c.target === SHARED || (c.target === SEVERAL && (c.ids?.length ?? 0) > 1)
  const sharedCount = ready.filter((p) => isShared(choiceOf(p))).length
  // Businesses that existed on the purchase date (Patrick 2026-12-12).
  const formedOn = (date: string) => active.filter((e) => !notYetFormed(e, date, entities.data))
  const label = (p: CardPurchase) => `${p.payee ?? p.description} (${formatMoney(BigInt(-p.amount_minor))}, ${formatDate(p.transaction_date)})`

  async function submit() {
    setBusy(true); setResult(null)
    const failed: { label: string; message: string }[] = []
    let shared = 0, business = 0
    for (const p of ready) {
      const c = choiceOf(p)
      try {
        const ids = c.target === SEVERAL ? c.ids ?? [] : null
        if (ids && ids.length === 1) await routeCardPurchase({ transaction: p.id, target: ids[0], code: c.code, vendor: p.payee ?? null })
        else await routeCardPurchase({ transaction: p.id, target: ids ? SHARED : c.target, code: c.code, vendor: p.payee ?? null, entities: ids })
        if (c.target === SHARED || (ids && ids.length > 1)) shared++; else business++
      } catch (e) {
        failed.push({ label: label(p), message: e instanceof Error ? e.message : String(e) })
      }
    }
    for (const k of ['transactions', 'expenses', 'financial_accounts', 'shared_expenses']) void qc.invalidateQueries({ queryKey: [k] })
    setChoices({})
    setResult({ shared, business, failed })
    setBusy(false)
  }

  function openImport() {
    if (cards.length === 1) setImporting(cards[0])
    else setPickCard(true)
  }

  if (!accounts.isLoading && cards.length === 0) {
    return (
      <Card>
        <div className="rounded-xl border border-attention/30 bg-attention-soft px-4 py-3 text-sm">
          <p className="font-medium text-attention">No business credit card yet</p>
          <p className="mt-0.5 text-ink/80">Add the shared card under the business that holds it (Financial Accounts on that business's page).
            Its purchases will then show up here to be assigned.</p>
        </div>
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      <Card title={rows.length ? `${rows.length} purchase${rows.length === 1 ? '' : 's'} to assign` : 'All caught up'}
        actions={<div className="flex gap-2">
          <Button variant="secondary" onClick={openImport}>Import card statement</Button>
          <Button variant="secondary" onClick={() => setAdding(true)}>Add purchase</Button>
        </div>}>
        <p className="-mt-1 mb-4 text-sm text-muted">
          Each purchase is shared across the businesses that were formed by its date, unless you pick one or several.
          {cards.length === 1 && <> Card: {cards[0].nickname}{cards[0].mask && ` ··${cards[0].mask}`} ({name(cards[0].entity_id)}).</>}
          {' '}Once the bank feed is connected, purchases will arrive here on their own.
        </p>
        <Table head={['Date', 'Purchase', 'Amount', 'Goes to', 'Category']}
          empty={purchases.isLoading ? 'Loading…' : rows.length === 0 ? 'No card purchases waiting. Import a statement or add a purchase.' : undefined}>
          {rows.map((p) => {
            const c = choiceOf(p)
            return (
              <tr key={p.id}>
                <Td className="whitespace-nowrap">{formatDate(p.transaction_date)}</Td>
                <Td>
                  <div>{p.payee ?? p.description}</div>
                  {cards.length > 1 && <div className="text-xs text-muted">{p.card_nickname}{p.card_mask && ` ··${p.card_mask}`}</div>}
                  {held(p) && (
                    <div className="mt-1 text-xs text-attention">
                      Looks like a purchase you already entered by hand.{' '}
                      <button type="button" className="underline" disabled={mark.isPending}
                        onClick={() => mark.mutate({ id: p.id, review_status: 'ignored' })}>Same one, hide it</button>{' · '}
                      <button type="button" className="underline" onClick={() => set(p, { keep: true })}>Different purchase</button>
                    </div>
                  )}
                </Td>
                <Td className="tabular whitespace-nowrap text-right">{formatMoney(BigInt(-p.amount_minor))}</Td>
                <Td>
                  <Select aria-label="Goes to" className={`w-60 ${isShared(c) ? 'text-accent' : ''}`} value={c.target}
                    onChange={(e) => {
                      if (e.target.value === SEVERAL) { setSeveral(c.ids ?? formedOn(p.transaction_date).map((x) => x.id)); setChoosing(p) }
                      else set(p, { target: e.target.value, ids: undefined })
                    }}
                    options={[[SHARED, `Shared (${formedOn(p.transaction_date).length} formed by then)`],
                              ...formedOn(p.transaction_date).map((e) => [e.id, e.legal_name] as const),
                              [SEVERAL, c.target === SEVERAL ? (c.ids ?? []).map(name).join(' + ') : 'Pick several…']]} />
                  {c.target === SEVERAL && <button type="button" className="mt-1 block text-xs text-accent"
                    onClick={() => { setSeveral(c.ids ?? []); setChoosing(p) }}>Change</button>}
                </Td>
                <Td>
                  <Select aria-label="Category" className={`w-64 ${c.code ? '' : 'border-attention/50'}`} value={c.code}
                    onChange={(e) => set(p, { code: e.target.value })}
                    options={[['', 'Choose a category…'], ...categories.map((a) => [a.code, a.name] as const)]} />
                </Td>
              </tr>
            )
          })}
        </Table>
        {rows.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center justify-end gap-4 border-t border-line pt-4">
            <p className="text-sm text-muted">
              {ready.length === 0 ? 'Choose a category for each purchase to submit it.' : <>
                {sharedCount > 0 && <>{sharedCount} to {SHARED_NAME}</>}
                {sharedCount > 0 && ready.length - sharedCount > 0 && ', '}
                {ready.length - sharedCount > 0 && <>{ready.length - sharedCount} to single businesses</>}
                {missing > 0 && <span className="text-attention"> · {missing} still need{missing === 1 ? 's' : ''} a category and will wait</span>}
                {dupes > 0 && <span className="text-attention"> · {dupes} possible duplicate{dupes === 1 ? '' : 's'} will wait</span>}
              </>}
            </p>
            <Button onClick={() => void submit()} disabled={busy || ready.length === 0}>
              {busy ? 'Submitting…' : `Submit ${ready.length || ''}`.trim()}
            </Button>
          </div>
        )}
        <ErrorNote error={mark.error} />
        {result && (
          <div className={`mt-4 rounded-lg px-3 py-2 text-sm ${result.failed.length ? 'bg-attention-soft' : 'bg-good-soft text-good'}`}>
            {result.shared + result.business > 0 && <p>
              Done: {result.shared > 0 && <>{result.shared} moved to {SHARED_NAME}</>}
              {result.shared > 0 && result.business > 0 && ' and '}
              {result.business > 0 && <>{result.business} moved to {result.business === 1 ? 'its business' : 'their businesses'}</>}.
              {result.shared > 0 && <> <button type="button" className="underline" onClick={onDone}>See shared expenses</button></>}
            </p>}
            {result.failed.map((f) => <p key={f.label} className="text-problem">{f.label}: {f.message}</p>)}
          </div>
        )}
      </Card>
      <Dialog open={!!choosing} title="Which businesses share this purchase?" onClose={() => setChoosing(null)}>
        {choosing && <>
          <BusinessPicker date={choosing.transaction_date} total={BigInt(-choosing.amount_minor)} value={{ ids: several, custom: null }}
            onChange={(v) => setSeveral(v.ids)} choices={active} allowCustom={false} />
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setChoosing(null)}>Cancel</Button>
            <Button disabled={several.length === 0} onClick={() => {
              set(choosing, several.length === 1 ? { target: several[0], ids: undefined } : { target: SEVERAL, ids: several })
              setChoosing(null)
            }}>Done</Button>
          </div>
        </>}
      </Dialog>
      {adding && <AddPurchase cards={cards} name={name} onClose={() => setAdding(false)} />}
      <Dialog open={pickCard} title="Which card is this statement for?" onClose={() => setPickCard(false)}>
        <ul className="space-y-2">
          {cards.map((c) => (
            <li key={c.id}><Button variant="secondary" className="w-full" onClick={() => { setPickCard(false); setImporting(c) }}>
              {c.nickname}{c.mask && ` ··${c.mask}`} ({name(c.entity_id)})</Button></li>
          ))}
        </ul>
      </Dialog>
      {importing && <ImportDialog account={importing} onClose={() => setImporting(null)} />}
    </div>
  )
}

function AddPurchase({ cards, name, onClose }: { cards: FinancialAccount[]; name: (id: string | null) => string; onClose: () => void }) {
  const add = useAddCardPurchase()
  const [f, setF] = useState({ card: cards[0]?.id ?? '', date: today(), amount: '', vendor: '', description: '' })
  const [amountError, setAmountError] = useState('')
  async function submit(e: FormEvent) {
    e.preventDefault()
    let cents: bigint
    try { cents = parseMoney(f.amount); if (cents <= 0n) throw new Error() } catch { return setAmountError('Enter the amount spent, like 19.99') }
    await add.mutateAsync({ account: f.card, date: f.date, amountMinor: cents, description: f.description.trim() || f.vendor.trim(), payee: f.vendor.trim() || null })
    onClose()
  }
  return (
    <Dialog open title="Add a card purchase" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <Field label="Amount"><Input required autoFocus inputMode="decimal" placeholder="0.00" value={f.amount}
            onChange={(e) => { setAmountError(''); setF({ ...f, amount: e.target.value }) }} /></Field>
          <Field label="Date"><Input type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Vendor"><Input required value={f.vendor} onChange={(e) => setF({ ...f, vendor: e.target.value })} /></Field>
          {cards.length > 1
            ? <Field label="Card"><Select required value={f.card} onChange={(e) => setF({ ...f, card: e.target.value })}
                options={cards.map((c) => [c.id, `${c.nickname}${c.mask ? ` ··${c.mask}` : ''} (${name(c.entity_id)})`] as const)} /></Field>
            : <Field label="Description (optional)"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>}
        </div>
        {amountError && <p className="text-sm text-problem">{amountError}</p>}
        <p className="text-sm text-muted">It goes into the list to be assigned, shared or to one business, when you submit.</p>
        <ErrorNote error={add.error} />
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={add.isPending}>{add.isPending ? 'Adding…' : 'Add purchase'}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

const useSharedTransactions = () =>
  useQuery({
    queryKey: ['shared_expenses'],
    queryFn: async () => {
      const { data, error } = await db().from('source_transactions').select('*')
        .eq('routed_to', 'shared').eq('review_status', 'reviewed').is('removed_at', null)
        .order('transaction_date', { ascending: false }).limit(1000)
      if (error) throw new Error(error.message)
      return data as (Txn & { routed_to: string })[]
    },
  })

function SharedRegister() {
  const shared = useSharedTransactions()
  const purchases = useCardPurchases()
  const waiting = (purchases.data ?? []).filter((p) => p.review_status === 'unreviewed').length
  const expenses = useExpenses()
  const accounts = useFinancialAccounts()
  const entities = useEntities()
  const voidExpense = useVoidExpense()
  const qc = useQueryClient()
  const [month, setMonth] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const name = (id: string | null) => entities.data?.find((e) => e.id === id)?.legal_name ?? ''
  const all = shared.data ?? []
  const months = [...new Set(all.map((t) => t.transaction_date.slice(0, 7)))].sort().reverse()
  const rows = all.filter((t) => !month || t.transaction_date.startsWith(month))
  const total = sum(rows.map((t) => BigInt(-t.amount_minor)))
  const year = today().slice(0, 4)
  const ytd = sum(all.filter((t) => t.transaction_date.startsWith(year)).map((t) => BigInt(-t.amount_minor)))
  const linesOf = (id: string) => (expenses.data ?? []).filter((l) => l.source_transaction_id === id && l.amount_minor > 0 && l.expense_detail_id)
  const card = (id: string) => accounts.data?.find((a) => a.id === id)

  // Per-business totals for the period shown.
  const byBusiness = new Map<string, bigint>()
  for (const t of rows) for (const l of linesOf(t.id)) byBusiness.set(l.entity_id, (byBusiness.get(l.entity_id) ?? 0n) + BigInt(l.amount_minor))

  async function undo(t: Txn) {
    const first = linesOf(t.id)[0]
    if (!first?.expense_detail_id) return
    const isCard = card(t.financial_account_id)?.account_type === 'credit_card'
    if (!confirm(isCard ? 'Send this purchase back to the card list to assign it again?' : 'Void this shared expense? Its entries are reversed in every business.')) return
    await voidExpense.mutateAsync(first.expense_detail_id)
    void qc.invalidateQueries({ queryKey: ['shared_expenses'] })
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label={month ? `Shared in ${month}` : 'Shared, all time'} value={formatMoney(total)} />
        <Stat label={`Shared in ${year}`} value={formatMoney(ytd)} />
        <Stat label="Card purchases to assign" value={String(waiting)} />
      </div>
      <Card title="Shared expenses" actions={
        <div className="w-44"><Select value={month} onChange={(e) => setMonth(e.target.value)}
          options={[['', 'All dates'], ...months.map((m) => [m, m] as const)]} /></div>}>
        <p className="-mt-1 mb-4 text-sm text-muted">
          Each one is split across the businesses and shows in every business's Cash Flow as its share.
          Monthly bills like rent, phone and internet are tracked under <Link className="text-accent" to="/codb">CODB</Link>.
        </p>
        <Table head={['Date', 'Vendor', 'Category', 'Paid from', 'Amount', '']}
          empty={shared.isLoading ? 'Loading…' : rows.length === 0 ? 'No shared expenses yet.' : undefined}>
          {rows.map((t) => {
            const lines = linesOf(t.id)
            const a = card(t.financial_account_id)
            const isOpen = open === t.id
            return [
              <tr key={t.id}>
                <Td className="whitespace-nowrap">{formatDate(t.transaction_date)}</Td>
                <Td>
                  <button type="button" className="text-left hover:text-accent" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : t.id)}>
                    {t.payee ?? t.description}
                    <span className="block text-xs text-muted">Split {lines.length} way{lines.length === 1 ? '' : 's'} {isOpen ? '▴' : '▾'}</span>
                  </button>
                </Td>
                <Td>{lines[0]?.account_name ?? '—'}</Td>
                <Td className="text-muted">{a ? `${a.nickname}${a.mask ? ` ··${a.mask}` : ''}` : ''}</Td>
                <Td className="tabular text-right">{formatMoney(BigInt(-t.amount_minor))}</Td>
                <Td className="text-right">
                  <Button variant="quiet" disabled={voidExpense.isPending} onClick={() => void undo(t)}>
                    {a?.account_type === 'credit_card' ? 'Reassign' : 'Void'}
                  </Button>
                </Td>
              </tr>,
              isOpen && (
                <tr key={`${t.id}-lines`} className="bg-page">
                  <td colSpan={6} className="px-4 py-3">
                    <ul className="grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
                      {lines.map((l) => (
                        <li key={l.expense_detail_id} className="flex justify-between gap-4">
                          <Link className="hover:text-accent" to={`/b/${l.entity_id}/cash-flow`}>{name(l.entity_id)}</Link>
                          <span className="tabular">{formatMoney(BigInt(l.amount_minor))}</span>
                        </li>
                      ))}
                    </ul>
                  </td>
                </tr>
              ),
            ]
          })}
        </Table>
        <ErrorNote error={voidExpense.error} />
      </Card>
      {byBusiness.size > 0 && (
        <Card title={month ? `Each business's share, ${month}` : "Each business's share"}>
          <ul className="divide-y divide-line text-sm">
            {[...byBusiness.entries()].sort((x, y) => byBusinessName({ legal_name: name(x[0]) }, { legal_name: name(y[0]) })).map(([id, amt]) => (
              <li key={id} className="flex justify-between py-2">
                <Link className="hover:text-accent" to={`/b/${id}/cash-flow`}>{name(id)}</Link>
                <span className="tabular">{formatMoney(amt)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-line bg-card p-5">
      <p className="text-sm text-muted">{label}</p>
      <p className="tabular mt-1 text-2xl font-semibold">{value}</p>
    </div>
  )
}
