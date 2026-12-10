import { useState, type FormEvent } from 'react'
import { parseMoney } from '../../lib/money'
import { today } from '../../lib/dates'
import { Button, Dialog, ErrorNote, Field, Input, Select } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { useFinancialAccounts, useManualExpense } from './api'
import { ExpenseFields, type ExpenseFieldValues } from './ExpenseFields'
import { MAX_BYTES, saveReceipt } from '../documents/api'
import { ReceiptPicker } from './ReceiptPicker'
import type { ReceiptGuess } from './receipt'

const LAST = 'cc.quickExpense.last'

export function QuickExpense({ onClose, defaultEntity }: { onClose: () => void; defaultEntity?: string }) {
  const accounts = useFinancialAccounts()
  const entities = useEntities()
  const save = useManualExpense()
  const last = JSON.parse(localStorage.getItem(LAST) ?? '{}') as { account?: string; entity?: string }
  const [f, setF] = useState({ date: today(), amount: '', description: '', account: last.account ?? '' })
  const [v, setV] = useState<ExpenseFieldValues>({ entity: defaultEntity ?? last.entity ?? '', expenseAccount: '', product: '', vendor: '', ownerTreatment: '' })
  const [amountError, setAmountError] = useState('')
  const [receipt, setReceipt] = useState<File | null>(null)
  const [receiptError, setReceiptError] = useState<unknown>(null)
  const payer = accounts.data?.find((a) => a.id === f.account)
  const name = (id: string | null) => entities.data?.find((e) => e.id === id)?.legal_name ?? 'Personal'

  async function submit(e: FormEvent) {
    e.preventDefault()
    let cents: bigint
    try {
      cents = parseMoney(f.amount)
      if (cents <= 0n) throw new Error()
    } catch {
      return setAmountError('Enter the amount spent, like 19.99')
    }
    const detailId = await save.mutateAsync({
      account: f.account, date: f.date, amountMinor: cents, description: f.description.trim() || v.vendor.trim(),
      entity: v.entity, expenseAccount: v.expenseAccount, product: v.product || null, vendor: v.vendor.trim() || null,
      ownerTreatment: payer?.ownership === 'personal' ? (v.ownerTreatment || null) : null,
    })
    localStorage.setItem(LAST, JSON.stringify({ account: f.account, entity: v.entity }))
    if (receipt) {
      try {
        await saveReceipt(v.entity, detailId as string, receipt, `Receipt: ${v.vendor.trim() || f.description.trim() || f.date}`, f.date)
      } catch (err) {
        // The expense is saved; tell the user the receipt didn't make it rather than losing it silently.
        return setReceiptError(err)
      }
    }
    onClose()
  }

  return (
    <Dialog open title="Add an expense" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ReceiptPicker file={receipt} onFile={setReceipt} onGuess={(g: ReceiptGuess) => {
          setF((x) => ({ ...x, amount: g.total ?? x.amount, date: g.date ?? x.date, description: x.description || g.vendor }))
          if (g.vendor) setV((x) => ({ ...x, vendor: x.vendor || g.vendor }))
        }} />
        <div className="grid grid-cols-3 gap-4">
          <Field label="Amount"><Input required autoFocus inputMode="decimal" placeholder="0.00" value={f.amount}
            onChange={(e) => { setAmountError(''); setF({ ...f, amount: e.target.value }) }} /></Field>
          <Field label="Date"><Input type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Paid from">
            <Select required value={f.account} onChange={(e) => setF({ ...f, account: e.target.value })}
              options={[['', 'Choose…'], ...(accounts.data ?? []).filter((a) => a.is_active)
                .map((a) => [a.id, `${a.nickname}${a.mask ? ` ··${a.mask}` : ''} (${name(a.entity_id)})`] as const)]} />
          </Field>
        </div>
        {amountError && <p className="text-sm text-problem">{amountError}</p>}
        <ExpenseFields v={v} set={(p) => setV({ ...v, ...p })} payerIsPersonal={payer?.ownership === 'personal'} />
        <Field label="Description (optional)"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        {payer && payer.entity_id && v.entity && payer.entity_id !== v.entity && (
          <p className="rounded-lg bg-accent-soft px-3 py-2 text-sm text-accent">
            {name(payer.entity_id)} is paying for {name(v.entity)}. Both ledgers will record the amount owed between them.
          </p>
        )}
        <ErrorNote error={save.error} />
        {receiptError != null && (
          <div className="rounded-lg bg-attention-soft px-3 py-2 text-sm">
            The expense was saved, but the receipt could not be stored. You can add it from the expense list. <ErrorNote error={receiptError} />
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{receiptError != null ? 'Close' : 'Cancel'}</Button>
          <Button type="submit" disabled={save.isPending || receiptError != null || (!!receipt && receipt.size > MAX_BYTES)}>{save.isPending ? 'Saving…' : 'Save expense'}</Button>
        </div>
      </form>
    </Dialog>
  )
}
