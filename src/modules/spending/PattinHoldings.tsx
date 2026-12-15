import { useMemo, useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { formatDate, today } from '../../lib/dates'
import { formatMoney, parseMoney } from '../../lib/money'
import { Button, Card, Dialog, DialogFooter, ErrorNote, Field, Input, PageHeader, Select, Table, Td } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { notYetFormed } from '../entities/types'
import {
  routeCardPurchase, useAddCardPurchase, useCardPurchases, useFinancialAccounts, useLedgerAccounts,
  useMarkTransaction, type CardPurchase, type FinancialAccount,
} from './api'
import { ImportDialog } from './ImportDialog'

export const SHARED_NAME = 'Pattin Holdings'

/**
 * The inbox for purchases on the business credit card. Each purchase is assigned to
 * one business (Patrick 2026-12-15: nothing is shared across businesses).
 */
export function PattinHoldings() {
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title={SHARED_NAME} subtitle="Purchases on the business credit card, waiting to be assigned to a business." />
      <CardInbox />
    </div>
  )
}

// target: the business id ('' until one is chosen).
type Choice = { target: string; code: string; keep?: boolean }

function CardInbox() {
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
  const [result, setResult] = useState<{ done: number; failed: { label: string; message: string }[] } | null>(null)

  const cards = (accounts.data ?? []).filter((a) => a.is_active && a.ownership === 'business' && a.account_type === 'credit_card')
  const rows = (purchases.data ?? []).filter((p) => p.review_status === 'unreviewed')
  const active = (entities.data ?? []).filter((e) => e.stage !== 'closed' && e.stage !== 'closing')
  const name = (id: string | null) => entities.data?.find((e) => e.id === id)?.legal_name ?? ''
  // Every business has the same chart of accounts, so categories are chosen by code.
  const categories = useMemo(() => {
    const first = entities.data?.[0]?.id
    return (ledger.data ?? []).filter((a) => a.entity_id === first && a.account_type === 'expense' && a.code !== '7040')
  }, [ledger.data, entities.data])
  const choiceOf = (p: CardPurchase): Choice => choices[p.id] ?? { target: '', code: p.suggested_code ?? '' }
  const set = (p: CardPurchase, patch: Partial<Choice>) => setChoices({ ...choices, [p.id]: { ...choiceOf(p), ...patch } })

  // A possible duplicate waits until you say whether it is the same purchase.
  const held = (p: CardPurchase) => p.possible_duplicate && !choiceOf(p).keep
  const ready = rows.filter((p) => choiceOf(p).target && choiceOf(p).code && !held(p))
  const missing = rows.filter((p) => !(choiceOf(p).target && choiceOf(p).code) && !held(p)).length
  const dupes = rows.filter(held).length
  // Businesses that existed on the purchase date (Patrick 2026-12-12).
  const formedOn = (date: string) => active.filter((e) => !notYetFormed(e, date, entities.data))
  const label = (p: CardPurchase) => `${p.payee ?? p.description} (${formatMoney(BigInt(-p.amount_minor))}, ${formatDate(p.transaction_date)})`

  async function submit() {
    setBusy(true); setResult(null)
    const failed: { label: string; message: string }[] = []
    let done = 0
    for (const p of ready) {
      const c = choiceOf(p)
      try {
        await routeCardPurchase({ transaction: p.id, target: c.target, code: c.code, vendor: p.payee ?? null })
        done++
      } catch (e) {
        failed.push({ label: label(p), message: e instanceof Error ? e.message : String(e) })
      }
    }
    for (const k of ['transactions', 'expenses', 'financial_accounts']) void qc.invalidateQueries({ queryKey: [k] })
    setChoices({})
    setResult({ done, failed })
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
          <p className="mt-0.5 text-ink/80">Add the business card under the business that holds it (Financial Accounts on that business's page).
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
          Pick the one business each purchase belongs to (only businesses formed by its date are listed) and its category.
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
                  <Select aria-label="Goes to" className={`w-60 ${c.target ? '' : 'border-attention/50'}`} value={c.target}
                    onChange={(e) => set(p, { target: e.target.value })}
                    options={[['', 'Choose a business…'], ...formedOn(p.transaction_date).map((e) => [e.id, e.legal_name] as const)]} />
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
              {ready.length === 0 ? 'Choose a business and a category for each purchase to submit it.' : <>
                {ready.length} ready
                {missing > 0 && <span className="text-attention"> · {missing} still need{missing === 1 ? 's' : ''} a business or category and will wait</span>}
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
            {result.done > 0 && <p>Done: {result.done} moved to {result.done === 1 ? 'its business' : 'their businesses'}.</p>}
            {result.failed.map((f) => <p key={f.label} className="text-problem">{f.label}: {f.message}</p>)}
          </div>
        )}
      </Card>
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
        <p className="text-sm text-muted">It goes into the list, to be assigned to one business when you submit.</p>
        <ErrorNote error={add.error} />
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={add.isPending}>{add.isPending ? 'Adding…' : 'Add purchase'}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}
