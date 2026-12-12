import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { formatDate } from '../../lib/dates'
import { formatMoney } from '../../lib/money'
import { Badge, Button, Card, Dialog, ErrorNote, PageHeader, Select, Table, Td } from '../../ui/kit'
import { useEntities } from '../entities/api'
import {
  isCardPurchase, useExpenses, useFinancialAccounts, useMarkTransaction, usePostExpense, usePostOwnerEquity, usePostTransfer,
  useTransactions, useTransferCandidates, useVoidExpense, type Txn,
} from './api'
import { AllocationDialog } from './AllocationDialog'
import { EditExpense } from './EditExpense'
import { EarlyExpenses } from './EarlyExpenses'
import { ExpenseFields, type ExpenseFieldValues } from './ExpenseFields'
import { QuickExpense } from './QuickExpense'
import { ReceiptBatch } from './ReceiptBatch'
import { latestPath, openDocument, openFile, saveReceipt, useArchiveDocument, useAttachReceipt, useUnattachedReceipts } from '../documents/api'
import { useQueryClient } from '@tanstack/react-query'

export function Expenses() {
  const { businessId } = useParams()
  const [tab, setTab] = useState<'register' | 'review'>('register')
  const [adding, setAdding] = useState<false | 'expense' | 'trip'>(false)
  const [scanning, setScanning] = useState(false)
  const review = useTransactions({ review: 'unreviewed' })
  const fas = useFinancialAccounts()
  const pending = (review.data ?? []).filter((t) => (!businessId || t.entity_id === businessId || t.entity_id === null)
    && !isCardPurchase(t, fas.data ?? [])).length

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Expenses" subtitle="Transfers and card payments are never counted as spending."
        actions={<div className="flex gap-2">
          <Button variant="secondary" onClick={() => setScanning(true)}>Scan receipts</Button>
          <Button variant="secondary" onClick={() => setAdding('trip')}>Log a trip</Button>
          <Button onClick={() => setAdding('expense')}>Add expense <span className="ml-1 opacity-70">N</span></Button>
        </div>} />
      <div className="mb-4 flex gap-1 rounded-xl bg-stone-100 p-1 text-sm w-fit">
        {(['register', 'review'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={`rounded-lg px-4 py-1.5 ${tab === t ? 'bg-card font-medium shadow-sm' : 'text-muted'}`}>
            {t === 'register' ? 'Register' : <>Needs review {pending > 0 && <Badge tone="attention">{pending}</Badge>}</>}
          </button>
        ))}
      </div>
      {tab === 'register' ? <><UnattachedReceipts entityId={businessId} /><Register entityId={businessId} /></> : <Review entityId={businessId} />}
      {adding && <QuickExpense defaultEntity={businessId} initialMode={adding} onClose={() => setAdding(false)} />}
      {scanning && <ReceiptBatch defaultEntity={businessId} onClose={() => setScanning(false)} />}
    </div>
  )
}

function Register({ entityId }: { entityId?: string }) {
  const expenses = useExpenses(entityId)
  const everyone = useExpenses()
  const entities = useEntities()
  const [scope, setScope] = useState<'all' | 'own' | 'shared'>('all')
  // A payment whose lines land in more than one business is a shared expense.
  const sharedTxns = new Set<string>()
  {
    const seen = new Map<string, string>()
    for (const l of everyone.data ?? []) {
      if (!l.source_transaction_id || l.is_voided) continue
      const first = seen.get(l.source_transaction_id)
      if (first === undefined) seen.set(l.source_transaction_id, l.entity_id)
      else if (first !== l.entity_id) sharedTxns.add(l.source_transaction_id)
    }
  }
  const isShared = (e: { source_transaction_id: string | null }) => !!e.source_transaction_id && sharedTxns.has(e.source_transaction_id)
  const voidExpense = useVoidExpense()
  const [month, setMonth] = useState('')
  const [splitting, setSplitting] = useState<{ txn: string; total: bigint } | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const qc = useQueryClient()
  const [receiptBusy, setReceiptBusy] = useState<string | null>(null)
  const [receiptError, setReceiptError] = useState<unknown>(null)
  async function viewReceipt(doc: string) {
    setReceiptError(null)
    try { const v = await latestPath(doc); if (v) await openFile(v.storage_path, v.file_name) } catch (e) { setReceiptError(e) }
  }
  async function addReceipt(e: { entity_id: string; expense_detail_id: string | null; vendor: string | null; memo: string | null; entry_date: string }, file: File | undefined) {
    if (!file || !e.expense_detail_id) return
    setReceiptError(null)
    setReceiptBusy(e.expense_detail_id)
    try {
      await saveReceipt(e.entity_id, e.expense_detail_id, file, `Receipt: ${e.vendor ?? e.memo ?? e.entry_date}`, e.entry_date)
      void qc.invalidateQueries({ queryKey: ['expenses'] })
      void qc.invalidateQueries({ queryKey: ['documents'] })
    } catch (err) { setReceiptError(err) } finally { setReceiptBusy(null) }
  }
  const all = expenses.data ?? []
  const months = [...new Set(all.map((e) => e.entry_date.slice(0, 7)))].sort().reverse()
  const [showVoided, setShowVoided] = useState(false)
  const inMonth = all.filter((e) => (!month || e.entry_date.startsWith(month))
    && (scope === 'all' || (scope === 'shared') === isShared(e)))
  // A voided line and its reversal cancel out; hiding both leaves the total unchanged.
  const voidedCount = inMonth.filter((e) => e.is_voided).length
  const rows = showVoided ? inMonth : inMonth.filter((e) => !e.is_voided)
  const total = rows.reduce((s, e) => s + BigInt(e.amount_minor), 0n)
  const ename = (id: string | null) => entities.data?.find((e) => e.id === id)?.legal_name ?? ''
  const paidBy: Record<string, string> = { entity_account: 'Business account', owner_personal: 'You personally', other_entity: 'Related business' }

  return (
    <Card actions={<div className="flex items-center gap-2">
      {entityId && (
        <div className="flex gap-1 rounded-xl bg-stone-100 p-1 text-sm">
          {([['all', 'All'], ['own', 'Only this business'], ['shared', 'Share of shared']] as const).map(([k, l]) => (
            <button key={k} type="button" aria-pressed={scope === k} onClick={() => setScope(k)}
              className={`whitespace-nowrap rounded-lg px-3 py-1 ${scope === k ? 'bg-card font-medium shadow-sm' : 'text-muted hover:text-ink'}`}>{l}</button>
          ))}
        </div>
      )}
      <Select className="w-44" value={month} onChange={(e) => setMonth(e.target.value)}
        options={[['', 'All dates'], ...months.map((m) => [m, m] as const)]} /></div>}
      title={`Total ${formatMoney(total)}`}>
      {entityId && <EarlyExpenses entityId={entityId} onEdit={setEditing} />}
      <Table head={['Date', 'Vendor', ...(entityId ? [] : ['Business']), 'Category', 'Paid by', 'Amount', '']}
        empty={expenses.isLoading ? 'Loading…' : rows.length === 0 ? 'No expenses recorded yet. Zero revenue and low spending are normal at this stage.' : undefined}>
        {rows.map((e) => (
          <tr key={`${e.entry_id}-${e.account_id}`} title={e.expense_detail_id && e.amount_minor > 0 ? 'Open to edit' : undefined}
            className={e.expense_detail_id && e.amount_minor > 0 ? 'cursor-pointer hover:bg-stone-50' : ''}
            onClick={(ev) => { if (e.expense_detail_id && e.amount_minor > 0 && !(ev.target as HTMLElement).closest('button,label,input')) setEditing(e.expense_detail_id) }}>
            <Td className="whitespace-nowrap">{formatDate(e.entry_date)}</Td>
            <Td>{e.vendor ?? e.memo}{isShared(e) && !e.is_voided && <span className="ml-2"><Badge tone="accent">Shared</Badge></span>}</Td>
            {!entityId && <Td>{ename(e.entity_id)}</Td>}
            <Td>{e.account_name}</Td>
            <Td className="text-muted">{e.is_voided ? (e.amount_minor < 0 ? 'Reversal' : 'Voided') : e.paid_by ? paidBy[e.paid_by] : e.amount_minor < 0 ? 'Reversal' : '—'}</Td>
            <Td className="tabular text-right">{formatMoney(BigInt(e.amount_minor))}</Td>
            <Td className="whitespace-nowrap text-right">
              {e.is_voided ? null : <>
              {e.receipt_document_id ? (
                <Button variant="quiet" onClick={() => void viewReceipt(e.receipt_document_id!)}>Receipt</Button>
              ) : e.expense_detail_id && e.amount_minor > 0 && (
                <label className="cursor-pointer px-3 py-1.5 text-sm text-muted hover:text-ink">
                  {receiptBusy === e.expense_detail_id ? 'Saving…' : 'Add receipt'}
                  <input type="file" accept="image/*,application/pdf" className="sr-only" disabled={receiptBusy !== null}
                    onChange={(ev) => void addReceipt(e, ev.target.files?.[0])} />
                </label>
              )}
              {e.expense_detail_id && e.amount_minor > 0 && (
                <Button variant="quiet" onClick={() => setEditing(e.expense_detail_id)}>Edit</Button>
              )}
              {e.source_transaction_id && e.amount_minor > 0 && (
                <Button variant="quiet" onClick={() => setSplitting({ txn: e.source_transaction_id!, total: BigInt(e.amount_minor) })}>Split</Button>
              )}
              {e.expense_detail_id && e.amount_minor > 0 && (
                <Button variant="quiet" disabled={voidExpense.isPending}
                  onClick={() => { if (confirm('Void this expense? Its ledger entries are reversed and the transaction returns to review.')) voidExpense.mutate(e.expense_detail_id!) }}>
                  Void
                </Button>
              )}
              </>}
            </Td>
          </tr>
        ))}
      </Table>
      {voidedCount > 0 && (
        <button type="button" className="mt-3 text-sm text-muted underline" onClick={() => setShowVoided(!showVoided)}>
          {showVoided ? 'Hide changed and removed entries' : `Show ${voidedCount} changed or removed ${voidedCount === 1 ? 'entry' : 'entries'} (they cancel out)`}
        </button>
      )}
      <ErrorNote error={voidExpense.error ?? receiptError} />
      {editing && <EditExpense detailId={editing} onClose={() => setEditing(null)} />}
      {splitting && <AllocationDialog transaction={splitting.txn} total={splitting.total} onClose={() => setSplitting(null)} />}
    </Card>
  )
}

/** Receipts stored for the business that aren't on an expense yet; each can be attached to one. */
function UnattachedReceipts({ entityId }: { entityId?: string }) {
  const receipts = useUnattachedReceipts(entityId)
  const expenses = useExpenses(entityId)
  const entities = useEntities()
  const attach = useAttachReceipt()
  const archive = useArchiveDocument()
  const [pick, setPick] = useState<Record<string, string>>({})
  const [error, setError] = useState<unknown>(null)
  const list = receipts.data ?? []
  if (!list.length) return null
  const open = (e: { is_voided?: boolean | null; expense_detail_id: string | null; amount_minor: number; receipt_document_id: string | null }) =>
    !e.is_voided && !!e.expense_detail_id && e.amount_minor > 0 && !e.receipt_document_id
  const ename = (id: string) => entities.data?.find((x) => x.id === id)?.legal_name ?? ''
  return (
    <div className="mb-4"><Card title="Receipts not on an expense yet">
      <p className="mb-3 text-sm text-muted">Receipts are kept with their expense. Pick the expense each one belongs to.</p>
      <ul className="divide-y divide-line text-sm">
        {list.map((r) => {
          const choices = (expenses.data ?? []).filter((e) => open(e) && e.entity_id === r.entity_id)
          return (
            <li key={r.id} className="flex flex-wrap items-center gap-3 py-2">
              <span className="min-w-48 flex-1">
                <button type="button" className="text-left font-medium hover:text-accent" onClick={() => { setError(null); openDocument(r.id).catch(setError) }}>{r.title}</button>
                <span className="block text-xs text-muted">{[!entityId && ename(r.entity_id), r.document_date && formatDate(r.document_date)].filter(Boolean).join(' · ')}</span>
              </span>
              <Select className="w-72" value={pick[r.id] ?? ''} onChange={(e) => setPick({ ...pick, [r.id]: e.target.value })}
                options={[['', choices.length ? 'Choose the expense…' : 'No expenses without a receipt'],
                  ...choices.map((e) => [e.expense_detail_id!, `${formatDate(e.entry_date)} · ${e.vendor ?? e.memo ?? e.account_name} · ${formatMoney(BigInt(e.amount_minor))}`] as const)]} />
              <Button variant="secondary" disabled={!pick[r.id] || attach.isPending}
                onClick={() => attach.mutate({ detailId: pick[r.id], documentId: r.id })}>Attach</Button>
              <Button variant="quiet" disabled={archive.isPending}
                onClick={() => { if (confirm('Remove this receipt? It is hidden, and the file is kept.')) archive.mutate(r.id) }}>Remove</Button>
            </li>
          )
        })}
      </ul>
      <ErrorNote error={attach.error ?? archive.error ?? error} />
    </Card></div>
  )
}

function Review({ entityId }: { entityId?: string }) {
  const txns = useTransactions({ review: 'unreviewed' })
  const accounts = useFinancialAccounts()
  const candidates = useTransferCandidates()
  const transfer = usePostTransfer()
  const mark = useMarkTransaction()
  const equity = usePostOwnerEquity()
  const [categorizing, setCategorizing] = useState<Txn | null>(null)
  // Purchases on the shared business card are assigned under Pattin Holdings instead.
  const mine = (txns.data ?? []).filter((t) => t.status === 'posted' && (!entityId || t.entity_id === entityId || t.entity_id === null))
  const cardCount = mine.filter((t) => isCardPurchase(t, accounts.data ?? [])).length
  const list = mine.filter((t) => !isCardPurchase(t, accounts.data ?? []))
  const acct = (id: string) => accounts.data?.find((a) => a.id === id)
  const pairFor = (t: Txn) => candidates.data?.find((c) => c.out_id === t.id || c.in_id === t.id)
  const err = transfer.error ?? mark.error ?? equity.error

  return (
    <Card>
      {cardCount > 0 && (
        <p className="mb-4 rounded-lg bg-accent-soft px-3 py-2 text-sm text-accent">
          {cardCount} business card purchase{cardCount === 1 ? ' is' : 's are'} waiting to be assigned under{' '}
          <Link className="font-medium underline" to="/pattin-holdings">Pattin Holdings</Link>.
        </p>
      )}
      <Table head={['Date', 'Description', 'Account', 'Amount', '']}
        empty={txns.isLoading ? 'Loading…' : list.length === 0 ? 'Nothing to review.' : undefined}>
        {list.map((t) => {
          const a = acct(t.financial_account_id)
          const pair = pairFor(t)
          const other = pair ? (txns.data ?? []).find((x) => x.id === (pair.out_id === t.id ? pair.in_id : pair.out_id)) : undefined
          return (
            <tr key={t.id}>
              <Td className="whitespace-nowrap">{formatDate(t.transaction_date)}</Td>
              <Td>{t.payee ?? t.description}{other && (
                <div className="text-xs text-accent">Looks like a transfer with {acct(other.financial_account_id)?.nickname}</div>)}</Td>
              <Td>{a?.nickname}{a?.ownership === 'personal' && <span className="text-muted"> (personal)</span>}</Td>
              <Td className={`tabular text-right ${t.amount_minor > 0 ? 'text-good' : ''}`}>{formatMoney(BigInt(t.amount_minor))}</Td>
              <Td className="whitespace-nowrap text-right">
                {pair && <Button variant="secondary" onClick={() => transfer.mutate({ out: pair.out_id, in: pair.in_id })}>Match transfer</Button>}
                <Button variant="quiet" onClick={() => setCategorizing(t)}>{t.amount_minor < 0 ? 'Expense' : 'Refund'}</Button>
                {a?.ownership === 'business' && t.amount_minor > 0 && (
                  <Button variant="quiet" onClick={() => equity.mutate({ transaction: t.id, kind: 'owner_contribution' })}>Owner deposit</Button>
                )}
                {a?.ownership === 'business' && t.amount_minor < 0 && (
                  <Button variant="quiet" onClick={() => equity.mutate({ transaction: t.id, kind: 'owner_distribution' })}>Owner draw</Button>
                )}
                {a?.ownership === 'personal' && (
                  <Button variant="quiet" onClick={() => mark.mutate({ id: t.id, review_status: 'ignored' })}>Not business</Button>
                )}
              </Td>
            </tr>
          )
        })}
      </Table>
      <ErrorNote error={err} />
      {categorizing && <Categorize txn={categorizing} personal={acct(categorizing.financial_account_id)?.ownership === 'personal'}
        defaultEntity={entityId ?? categorizing.entity_id ?? ''} onClose={() => setCategorizing(null)} />}
    </Card>
  )
}

function Categorize({ txn, personal, defaultEntity, onClose }: { txn: Txn; personal: boolean; defaultEntity: string; onClose: () => void }) {
  const post = usePostExpense()
  const [v, setV] = useState<ExpenseFieldValues>({ entity: defaultEntity, expenseAccount: '', product: '', vendor: txn.payee ?? '', ownerTreatment: '' })
  async function submit(e: FormEvent) {
    e.preventDefault()
    await post.mutateAsync({ transaction: txn.id, entity: v.entity, expenseAccount: v.expenseAccount, product: v.product || null,
      vendor: v.vendor || null, ownerTreatment: personal ? (v.ownerTreatment || null) : null })
    onClose()
  }
  return (
    <Dialog open title={`${txn.description} · ${formatMoney(BigInt(txn.amount_minor))}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ExpenseFields v={v} set={(p) => setV({ ...v, ...p })} payerIsPersonal={personal} date={txn.transaction_date} />
        <ErrorNote error={post.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={post.isPending}>Post</Button>
        </div>
      </form>
    </Dialog>
  )
}
