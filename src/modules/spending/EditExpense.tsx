import { useState, type FormEvent } from 'react'
import { parseMoney, toDecimal } from '../../lib/money'
import { Button, Dialog, DialogFooter, ErrorNote, Field, Input, TextArea, Select } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { latestPath, MAX_BYTES, openFile, saveReceipt } from '../documents/api'
import { useEditExpense, useExpenseDetail, useFinancialAccounts, useLedgerAccounts, useReshareExpense } from './api'
import { ExpenseFields, type ExpenseFieldValues } from './ExpenseFields'
import { BusinessPicker } from './BusinessPicker'
import { carryCategory, pickProblem } from './businessPick'
import { notYetFormed } from '../entities/types'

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
  const [f, setF] = useState({ date: t0.transaction_date, amount: toDecimal(BigInt(Math.abs(t0.amount_minor))), account: t0.financial_account_id, description: t0.description, notes: d.notes ?? '' })
  // A split (several categories of one business) is edited as one line in the first line's category.
  const [v, setV] = useState<ExpenseFieldValues>({ entity: d.entity_id, expenseAccount: d.split ? d.lines[0].expense_account_id : d.expense_account_id,
    product: d.split ? '' : d.product_id ?? '', vendor: d.vendor ?? '', ownerTreatment: d.owner_treatment ?? '' })
  const [receipt, setReceipt] = useState<File | null>(null)
  const [problem, setProblem] = useState('')
  const [receiptError, setReceiptError] = useState<unknown>(null)

  const t = d.source_transactions
  const fromBank = t.source !== 'manual'
  const locked = fromBank
  const choices = (entities.data ?? []).filter((e) => (e.stage !== 'closed' && e.stage !== 'closing'
    && (!ledger.data || ledger.data.some((a) => a.entity_id === e.id && a.account_type === 'expense'))) || e.id === v.entity)
  const name = (id: string | null) => entities.data?.find((e) => e.id === id)?.legal_name ?? 'Personal'
  const reason = (id: string) => { const e = entities.data?.find((x) => x.id === id); return e ? notYetFormed(e, f.date, entities.data) : null }
  const pickError = entities.data && !d.onTrip ? pickProblem(v.entity, reason, (id) => name(id)) : ''
  const setPick = (id: string) => setV({ ...v, entity: id, product: '', expenseAccount: carryCategory(id, v.expenseAccount, ledger.data ?? []) })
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
    if (pickError) return setProblem(pickError)
    let newIds: { entity: string; id: string }[]
    if (d.split) {
      const lines = [{ entity: v.entity, amount_minor: (cents ?? BigInt(Math.abs(t.amount_minor))).toString(), product: v.product || null, expense_account: v.expenseAccount }]
      const ids = await reshare.mutateAsync({
        detail: d.id, lines, vendor: v.vendor.trim() || null, ownerTreatment: payer?.ownership === 'personal' ? (v.ownerTreatment || null) : null,
        notes: f.notes.trim() || null, date: locked ? null : f.date, amountMinor: cents, account: locked ? null : f.account,
        description: locked ? null : f.description.trim() || null,
      })
      newIds = ids.map((id) => ({ id, entity: v.entity }))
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
        {d.onTrip
          ? <ExpenseFields v={v} payerIsPersonal={payer?.ownership === 'personal'} date={f.date} set={(p) => setV({ ...v, ...p })} />
          : <>
              <BusinessPicker date={f.date} value={v.entity} onChange={setPick} choices={choices} problem={pickError} />
              <ExpenseFields hideEntity v={v} payerIsPersonal={payer?.ownership === 'personal'} set={(p) => setV({ ...v, ...p })} />
            </>}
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
