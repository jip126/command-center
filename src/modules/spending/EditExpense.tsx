import { useState, type FormEvent } from 'react'
import { allocate, formatMoney, parseMoney, sum, toDecimal } from '../../lib/money'
import { Button, Dialog, DialogFooter, ErrorNote, Field, Input, TextArea, Select } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { latestPath, MAX_BYTES, openFile, saveReceipt } from '../documents/api'
import { useEditExpense, useExpenseDetail, useFinancialAccounts, useLedgerAccounts, useReshareExpense } from './api'
import { ExpenseFields, SHARED, type ExpenseFieldValues } from './ExpenseFields'

/**
 * Open a logged expense and change it. Saving reverses the old ledger entries and
 * posts the expense again; nothing is deleted. Bank-file rows, split lines and
 * mileage days keep the values that come from elsewhere.
 */
export function EditExpense({ detailId, onClose }: { detailId: string; onClose: () => void }) {
  const detail = useExpenseDetail(detailId)
  if (!detail.data) {
    return <Dialog open title="Edit expense" onClose={onClose}>{detail.error ? <ErrorNote error={detail.error} /> : <p className="text-muted">Loading…</p>}</Dialog>
  }
  return <EditForm d={detail.data} onClose={onClose} />
}

function EditForm({ d, onClose }: { d: NonNullable<ReturnType<typeof useExpenseDetail>['data']>; onClose: () => void }) {
  const accounts = useFinancialAccounts()
  const entities = useEntities()
  const edit = useEditExpense()
  const reshare = useReshareExpense()
  const ledger = useLedgerAccounts()
  const t0 = d.source_transactions
  const codeOf = (id: string) => ledger.data?.find((a) => a.id === id)?.code ?? ''
  const [f, setF] = useState({ date: t0.transaction_date, amount: toDecimal(BigInt(Math.abs(t0.amount_minor))), account: t0.financial_account_id, description: t0.description, notes: d.notes ?? '' })
  const [v, setV] = useState<ExpenseFieldValues>({ entity: d.split ? SHARED : d.entity_id, expenseAccount: d.split ? '' : d.expense_account_id,
    product: d.split ? '' : d.product_id ?? '', vendor: d.vendor ?? '', ownerTreatment: d.owner_treatment ?? '' })
  // Shares when the expense is shared: business id -> amount typed (a split loads its current lines).
  const [shares, setShares] = useState<Record<string, string> | null>(d.split
    ? Object.fromEntries(d.lines.map((l) => [l.entity_id, toDecimal(BigInt(l.amount_minor ?? 0))])) : null)
  // A split's category is filled in once the categories load.
  if (d.split && !v.expenseAccount && ledger.data) {
    const code = codeOf(d.lines[0].expense_account_id)
    if (code) setV({ ...v, expenseAccount: code })
  }
  const [receipt, setReceipt] = useState<File | null>(null)
  const [problem, setProblem] = useState('')
  const [receiptError, setReceiptError] = useState<unknown>(null)

  const t = d.source_transactions
  const fromBank = t.source !== 'manual'
  const locked = fromBank
  const shared = v.entity === SHARED
  const total = (() => { try { const c = parseMoney(f.amount); return c > 0n ? c : null } catch { return null } })()
  const sharers = (entities.data ?? []).filter((e) => e.stage !== 'closed' && e.stage !== 'closing'
    && (!ledger.data || ledger.data.some((a) => a.entity_id === e.id && a.account_type === 'expense')))
  const equalShares = (ids: string[]) => Object.fromEntries(ids.map((id, i) => [id, toDecimal(total ? allocate(total, ids.map(() => 1n))[i] : 0n)]))
  const shareRows = Object.entries(shares ?? {}).map(([id, amt]) => {
    try { return { id, cents: parseMoney(amt) } } catch { return { id, cents: -1n } }
  })
  const shareTotal = sum(shareRows.filter((r) => r.cents > 0n).map((r) => r.cents))
  const shareProblem = !shared ? '' : shareRows.length === 0 ? 'Pick at least one business to share it.'
    : shareRows.some((r) => r.cents <= 0n) ? 'Each share needs an amount.'
    : total && shareTotal !== total ? `The shares add up to ${formatMoney(shareTotal)}, not ${formatMoney(total)}.` : ''
  const name = (id: string | null) => entities.data?.find((e) => e.id === id)?.legal_name ?? 'Personal'
  const payer = accounts.data?.find((a) => a.id === f.account)
  const options = (accounts.data ?? []).filter((a) => a.is_active || a.id === f.account)
    .map((a) => [a.id, `${a.nickname}${a.mask ? ` ··${a.mask}` : ''} (${a.ownership === 'personal' ? 'personal' : name(a.entity_id)})`] as const)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setProblem('')
    let cents: bigint | null = null
    if (!locked && !d.mileage) {
      try { cents = parseMoney(f.amount); if (cents <= 0n) throw new Error() } catch { return setProblem('Enter the amount spent, like 19.99') }
    }
    if (receipt && receipt.size > MAX_BYTES) return setProblem('The receipt is over 50 MB.')
    if (shared && shareProblem) return setProblem(shareProblem)
    let newIds: { entity: string; id: string }[]
    if (shared || d.split) {
      const targets = shared ? shareRows : [{ id: v.entity, cents: total ?? 0n }]
      const missing = targets.find((r) => shared && !ledger.data?.some((a) => a.entity_id === r.id && a.code === v.expenseAccount))
      if (missing) return setProblem(`${name(missing.id)} has no category with code ${v.expenseAccount}.`)
      const lines = targets.map((r) => ({
        entity: r.id, amount_minor: r.cents.toString(), product: shared ? null : v.product || null,
        expense_account: shared ? ledger.data!.find((a) => a.entity_id === r.id && a.code === v.expenseAccount)!.id : v.expenseAccount,
      }))
      const ids = await reshare.mutateAsync({
        detail: d.id, lines, vendor: v.vendor.trim() || null, ownerTreatment: payer?.ownership === 'personal' ? (v.ownerTreatment || null) : null,
        notes: f.notes.trim() || null, date: locked ? null : f.date, amountMinor: cents, account: locked ? null : f.account,
        description: locked ? null : f.description.trim() || null,
      })
      newIds = ids.map((id, i) => ({ id, entity: lines[i].entity }))
    } else {
    const newId = await edit.mutateAsync({
      detail: d.id, entity: v.entity, expenseAccount: v.expenseAccount, product: v.product || null, vendor: v.vendor.trim() || null,
      ownerTreatment: payer?.ownership === 'personal' ? (v.ownerTreatment || null) : null, notes: f.notes.trim() || null,
      date: locked ? null : f.date, amountMinor: cents, account: locked || d.mileage ? null : f.account,
      description: locked ? null : f.description.trim() || null,
    })
    newIds = [{ id: newId, entity: v.entity }]
    }
    if (receipt) {
      try {
        for (const n of newIds) await saveReceipt(n.entity, n.id, receipt, `Receipt: ${v.vendor.trim() || f.description || f.date}`, f.date)
      } catch (err) { return setReceiptError(err) }
    }
    onClose()
  }

  async function viewReceipt() {
    const r = await latestPath(d.receipt_document_id!)
    if (r) await openFile(r.storage_path, r.file_name)
  }

  return (
    <Dialog open title="Edit expense" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-3 gap-4">
          <Field label="Amount">
            <Input required inputMode="decimal" value={f.amount} disabled={locked || d.mileage} onChange={(e) => setF({ ...f, amount: e.target.value })} />
          </Field>
          <Field label="Date"><Input type="date" required value={f.date} disabled={locked} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Paid from">
            <Select required value={f.account} disabled={locked || d.mileage} onChange={(e) => setF({ ...f, account: e.target.value })} options={options} />
          </Field>
        </div>
        {locked && (
          <p className="text-xs text-muted">
            This came from a bank file, so its amount, date and account stay as the bank shows them.
          </p>
        )}
        {!locked && d.mileage && <p className="text-xs text-muted">A mileage amount comes from its miles. To change it, remove the drive day from the trip and add it again.</p>}
        <ExpenseFields v={v} payerIsPersonal={payer?.ownership === 'personal'} allowShared={!d.onTrip && sharers.length > 1}
          set={(p) => {
            if (p.entity === SHARED && v.entity !== SHARED) setShares(equalShares(sharers.map((e) => e.id)))
            setV({ ...v, ...p, ...(p.entity === SHARED && d.split ? { expenseAccount: codeOf(d.lines[0].expense_account_id) } : {}) })
          }} />
        {shared && (
          <div className="rounded-lg border border-line p-3">
            <div className="mb-2 flex items-center justify-between text-sm">
              <span className="text-muted">Untick any business it doesn't apply to.</span>
              <button type="button" className="text-accent" onClick={() => setShares(equalShares(Object.keys(shares ?? {})))}>Split equally</button>
            </div>
            <ul className="space-y-1.5 text-sm">
              {sharers.map((e) => {
                const on = shares != null && e.id in shares
                return (
                  <li key={e.id} className="flex items-center gap-3">
                    <input type="checkbox" checked={on} onChange={() => {
                      const ids = on ? Object.keys(shares ?? {}).filter((x) => x !== e.id) : [...Object.keys(shares ?? {}), e.id]
                      setShares(equalShares(sharers.map((x) => x.id).filter((x) => ids.includes(x))))
                    }} />
                    <span className="flex-1">{e.legal_name}</span>
                    {on && <div className="w-28 shrink-0"><Input className="text-right" inputMode="decimal" aria-label={`${e.legal_name} share`} value={shares![e.id]}
                      onChange={(ev) => setShares({ ...shares, [e.id]: ev.target.value })} /></div>}
                  </li>
                )
              })}
            </ul>
            {shareProblem && <p className="mt-2 text-sm text-problem">{shareProblem}</p>}
          </div>
        )}
        {!locked && <Field label="Description"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>}
        <Field label="Notes (optional)"><TextArea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <div className="flex items-center gap-4 text-sm">
          {d.receipt_document_id && <button type="button" className="text-accent" onClick={() => void viewReceipt()}>View receipt</button>}
          <label className="cursor-pointer text-accent">
            {receipt ? `📎 ${receipt.name}` : d.receipt_document_id ? 'Replace receipt' : '+ Attach receipt'}
            <input type="file" accept="image/*,application/pdf" className="sr-only" onChange={(e) => setReceipt(e.target.files?.[0] ?? null)} />
          </label>
        </div>
        <p className="text-xs text-muted">Saving reverses the original entries and records the expense again. Nothing is deleted.</p>
        {problem && <p className="text-sm text-problem">{problem}</p>}
        <ErrorNote error={edit.error ?? reshare.error} />
        {receiptError != null && (
          <div className="rounded-lg bg-attention-soft px-3 py-2 text-sm">The changes were saved, but the receipt could not be stored. <ErrorNote error={receiptError} /></div>
        )}
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>{receiptError != null ? 'Close' : 'Cancel'}</Button>
          <Button type="submit" disabled={edit.isPending || reshare.isPending || receiptError != null}>{edit.isPending || reshare.isPending ? 'Saving…' : 'Save changes'}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}
