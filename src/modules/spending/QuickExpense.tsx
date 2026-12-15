import { useState, type FormEvent } from 'react'
import { parseMoney } from '../../lib/money'
import { today } from '../../lib/dates'
import { Button, Dialog, DialogFooter, ErrorNote, Field, Input, Select } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { isAutoPersonal, isPersonalChoice, personalChoices, resolvePayFrom, useFinancialAccounts, useLedgerAccounts, useManualExpense } from './api'
import { ExpenseFields, type ExpenseFieldValues } from './ExpenseFields'
import { BusinessPicker } from './BusinessPicker'
import { carryCategory, pickProblem } from './businessPick'
import { notYetFormed } from '../entities/types'
import { MAX_BYTES, saveReceipt } from '../documents/api'
import { ReceiptPicker } from './ReceiptPicker'
import { MileageForm, TripBuilder } from './Trips'
import type { ReceiptGuess } from './receipt'

const LAST = 'cc.quickExpense.last'

export type QuickMode = 'expense' | 'mileage' | 'trip'

export function QuickExpense({ onClose, defaultEntity, initialMode = 'expense' }: { onClose: () => void; defaultEntity?: string; initialMode?: QuickMode }) {
  const accounts = useFinancialAccounts()
  const entities = useEntities()
  const save = useManualExpense()
  const last = JSON.parse(localStorage.getItem(LAST) ?? '{}') as { account?: string; entity?: string }
  const [f, setF] = useState({ date: today(), amount: '', description: '', account: last.account ?? '' })
  // An old "shared" choice from before expenses had to belong to one business starts empty.
  const startWith = defaultEntity ?? (last.entity === 'shared' ? '' : last.entity ?? '')
  const [v, setV] = useState<ExpenseFieldValues>({ entity: startWith, expenseAccount: '', product: '', vendor: '', ownerTreatment: '' })
  const [mode, setMode] = useState<QuickMode>(initialMode)
  const [amountError, setAmountError] = useState('')
  const [receipt, setReceipt] = useState<File | null>(null)
  const [receiptError, setReceiptError] = useState<unknown>(null)
  const ledger = useLedgerAccounts()
  const [payError, setPayError] = useState<unknown>(null)
  const [touched, setTouched] = useState(false)
  // Whose cost: exactly one business (Patrick 2026-12-15), formed by the expense date
  // (Patrick 2026-12-12). Businesses with no expense categories of their own can't take it.
  const hasChart = (id: string) => !ledger.data || ledger.data.some((a) => a.entity_id === id && a.account_type === 'expense')
  const choices = (entities.data ?? []).filter((e) => (e.stage !== 'closed' && e.stage !== 'closing' && hasChart(e.id)) || e.id === v.entity)
  const setPick = (id: string) => {
    setTouched(true)
    setV({ ...v, entity: id, product: '', expenseAccount: carryCategory(id, v.expenseAccount, ledger.data ?? []) })
  }
  const reason = (id: string) => { const e = entities.data?.find((x) => x.id === id); return e ? notYetFormed(e, f.date, entities.data) : null }
  // Defined before pickError: pickProblem calls it right away when a business can't take the date.
  const name = (id: string | null) => entities.data?.find((e) => e.id === id)?.legal_name ?? 'Personal'
  const pickError = entities.data ? pickProblem(v.entity, reason, (id) => name(id)) : ''
  const payer = isPersonalChoice(f.account)
    ? { ownership: 'personal' as const, entity_id: null }
    : accounts.data?.find((a) => a.id === f.account)

  async function submit(e: FormEvent) {
    e.preventDefault()
    let cents: bigint
    try {
      cents = parseMoney(f.amount)
      if (cents <= 0n) throw new Error()
    } catch {
      return setAmountError('Enter the amount spent, like 19.99')
    }
    let account: string
    try { account = await resolvePayFrom(f.account, accounts.data ?? []) } catch (err) { return setPayError(err) }
    if (pickError) return setTouched(true)
    const detailId = await save.mutateAsync({
      account, date: f.date, amountMinor: cents, description: f.description.trim() || v.vendor.trim(),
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
    <Dialog open wide={mode === 'trip'} title={mode === 'trip' ? 'Log a long trip' : mode === 'mileage' ? 'Log a local trip' : 'Add an expense'} onClose={onClose}>
      <div className="mb-4 flex w-fit gap-1 rounded-xl bg-stone-100 p-1 text-sm">
        {([['expense', 'Expense'], ['mileage', 'Local trip'], ['trip', 'Long trip']] as const).map(([k, label]) => (
          <button key={k} type="button" onClick={() => setMode(k)}
            className={`rounded-lg px-4 py-1.5 ${mode === k ? 'bg-card font-medium shadow-sm' : 'text-muted'}`}>{label}</button>
        ))}
      </div>
      {mode === 'trip' ? <TripBuilder defaultEntity={startWith || undefined} onDone={onClose} onCancel={onClose} /> :
       mode === 'mileage' ? <MileageForm defaultEntity={startWith || undefined} onDone={onClose} onCancel={onClose} /> :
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
              options={[['', 'Choose…'], ...personalChoices, ...(accounts.data ?? []).filter((a) => a.is_active && !isAutoPersonal(a))
                .map((a) => [a.id, `${a.nickname}${a.mask ? ` ··${a.mask}` : ''} (${name(a.entity_id)})`] as const)]} />
          </Field>
        </div>
        {amountError && <p className="text-sm text-problem">{amountError}</p>}
        <BusinessPicker date={f.date} value={v.entity} onChange={setPick} choices={choices} problem={v.entity || touched ? pickError : ''} />
        <ExpenseFields hideEntity v={v} set={(p) => setV({ ...v, ...p })} payerIsPersonal={payer?.ownership === 'personal'} />
        <Field label="Description (optional)"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        {payer && payer.entity_id && v.entity && payer.entity_id !== v.entity && (
          <p className="rounded-lg bg-accent-soft px-3 py-2 text-sm text-accent">
            {name(payer.entity_id)} is paying for {name(v.entity)}. Both ledgers will record the amount owed between them.
          </p>
        )}
        <ErrorNote error={save.error ?? payError} />
        {receiptError != null && (
          <div className="rounded-lg bg-attention-soft px-3 py-2 text-sm">
            The expense was saved, but the receipt could not be stored. You can add it from the expense list. <ErrorNote error={receiptError} />
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>{receiptError != null ? 'Close' : 'Cancel'}</Button>
          <Button type="submit" disabled={save.isPending || !!pickError || receiptError != null || (!!receipt && receipt.size > MAX_BYTES)}>{save.isPending ? 'Saving…' : 'Save expense'}</Button>
        </DialogFooter>
      </form>}
    </Dialog>
  )
}
