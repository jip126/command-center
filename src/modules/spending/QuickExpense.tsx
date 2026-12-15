import { useEffect, useState, type FormEvent } from 'react'
import { parseMoney } from '../../lib/money'
import { db, unwrap } from '../../lib/supabase'
import { useQueryClient } from '@tanstack/react-query'
import { today } from '../../lib/dates'
import { Button, Dialog, DialogFooter, ErrorNote, Field, Input, Select } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { markSharedExpense, isAutoPersonal, isPersonalChoice, personalChoices, resolvePayFrom, useFinancialAccounts, useLedgerAccounts, useManualExpense } from './api'
import { ExpenseFields, SHARED, type ExpenseFieldValues } from './ExpenseFields'
import { BusinessPicker } from './BusinessPicker'
import { carryCategory, emptyPick, entityValue, pickProblem, pickShares, type BusinessPick } from './businessPick'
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
  const startWith = defaultEntity ?? last.entity ?? ''
  const [v, setV] = useState<ExpenseFieldValues>({ entity: startWith === SHARED ? '' : startWith, expenseAccount: '', product: '', vendor: '', ownerTreatment: '' })
  const [mode, setMode] = useState<QuickMode>(initialMode)
  const [amountError, setAmountError] = useState('')
  const [receipt, setReceipt] = useState<File | null>(null)
  const [receiptError, setReceiptError] = useState<unknown>(null)
  const ledger = useLedgerAccounts()
  const qc = useQueryClient()
  const [sharedSaving, setSharedSaving] = useState(false)
  const [sharedError, setSharedError] = useState<unknown>(null)
  // Whose cost: one business, several or all, with checkboxes. Only businesses formed
  // by the expense date can take it (Patrick 2026-12-12). Businesses with no expense
  // categories of their own can't take a share.
  const hasChart = (id: string) => !ledger.data || ledger.data.some((a) => a.entity_id === id && a.account_type === 'expense')
  const [pick, setPickState] = useState<BusinessPick>(startWith && startWith !== SHARED ? { ids: [startWith], custom: null } : emptyPick)
  const [touched, setTouched] = useState(false)
  const choices = (entities.data ?? []).filter((e) => (e.stage !== 'closed' && e.stage !== 'closing' && hasChart(e.id)) || pick.ids.includes(e.id))
  // Last time it was shared: start with every business formed by the date.
  useEffect(() => {
    if (startWith === SHARED && !touched && entities.data && pick.ids.length === 0) {
      const p = { ids: choices.filter((e) => !notYetFormed(e, f.date, entities.data)).map((e) => e.id), custom: null }
      setPickState(p)
      setV((x) => ({ ...x, entity: entityValue(p) }))
    }
  }, [entities.data, ledger.data]) // eslint-disable-line react-hooks/exhaustive-deps
  const setPick = (p: BusinessPick) => {
    setTouched(true)
    const next = entityValue(p)
    setV({ ...v, entity: next, product: '', expenseAccount: carryCategory(v.entity, next, v.expenseAccount, ledger.data ?? []) })
    setPickState(p)
  }
  const shared = v.entity === SHARED
  const total = (() => { try { const c = parseMoney(f.amount); return c > 0n ? c : null } catch { return null } })()
  const reason = (id: string) => { const e = entities.data?.find((x) => x.id === id); return e ? notYetFormed(e, f.date, entities.data) : null }
  // Defined before shareProblem: pickProblem calls it right away when a business can't take the date.
  const name = (id: string | null) => entities.data?.find((e) => e.id === id)?.legal_name ?? 'Personal'
  const shareProblem = entities.data ? pickProblem(pick, total, reason, (id) => name(id)) : ''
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
    try { account = await resolvePayFrom(f.account, accounts.data ?? []) } catch (err) { return setSharedError(err) }
    if (shareProblem) return
    if (shared) return submitShared(cents, account)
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

  async function submitShared(cents: bigint, account: string) {
    if (shareProblem) return
    setSharedSaving(true); setSharedError(null)
    try {
      const lines = pickShares(pick, cents).map((s) => {
        const acct = ledger.data?.find((a) => a.entity_id === s.id && a.code === v.expenseAccount)
        if (!acct) throw new Error(`${name(s.id)} has no category with code ${v.expenseAccount}.`)
        return { entity: s.id, expense_account: acct.id, amount_minor: s.cents.toString() }
      }).filter((l) => l.amount_minor !== '0')
      const description = f.description.trim() || v.vendor.trim() || 'Shared expense'
      const owner = payer?.ownership === 'personal' ? (v.ownerTreatment || null) : null
      const ids = lines.length === 1
        ? [await unwrap<string>(db().rpc('record_manual_expense', {
            p_account: account, p_date: f.date, p_amount_minor: lines[0].amount_minor, p_description: description,
            p_entity: lines[0].entity, p_expense_account: lines[0].expense_account, p_product: null, p_vendor: v.vendor.trim() || null,
            p_owner_treatment: owner, p_tax_label: null, p_notes: null, p_is_recurring: false }))]
        : await unwrap<string[]>(db().rpc('record_split_expense', {
            p_account: account, p_date: f.date, p_description: description, p_lines: lines,
            p_vendor: v.vendor.trim() || null, p_owner_treatment: owner }))
      // Listed under Pattin Holdings with the other shared costs.
      try { await markSharedExpense(ids) } catch { /* the expense is saved either way */ }
      localStorage.setItem(LAST, JSON.stringify({ account: f.account, entity: SHARED }))
      for (const k of ['transactions', 'expenses', 'financial_accounts', 'tasks', 'shared_expenses']) void qc.invalidateQueries({ queryKey: [k] })
      if (receipt) {
        try {
          for (const [i, l] of lines.entries()) await saveReceipt(l.entity, ids[i], receipt, `Receipt: ${v.vendor.trim() || description}`, f.date)
        } catch (err) { setSharedSaving(false); return setReceiptError(err) }
      }
      onClose()
    } catch (err) { setSharedError(err) } finally { setSharedSaving(false) }
  }

  return (
    <Dialog open wide={mode === 'trip'} title={mode === 'trip' ? 'Log a long trip' : mode === 'mileage' ? 'Log a local trip' : 'Add an expense'} onClose={onClose}>
      <div className="mb-4 flex w-fit gap-1 rounded-xl bg-stone-100 p-1 text-sm">
        {([['expense', 'Expense'], ['mileage', 'Local trip'], ['trip', 'Long trip']] as const).map(([k, label]) => (
          <button key={k} type="button" onClick={() => setMode(k)}
            className={`rounded-lg px-4 py-1.5 ${mode === k ? 'bg-card font-medium shadow-sm' : 'text-muted'}`}>{label}</button>
        ))}
      </div>
      {mode === 'trip' ? <TripBuilder defaultEntity={defaultEntity ?? (last.entity !== SHARED ? last.entity : undefined)} onDone={onClose} onCancel={onClose} /> :
       mode === 'mileage' ? <MileageForm defaultEntity={defaultEntity ?? (last.entity !== SHARED ? last.entity : undefined)} onDone={onClose} onCancel={onClose} /> :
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
        <BusinessPicker date={f.date} total={total} value={pick} onChange={setPick} choices={choices} problem={pick.ids.length || touched ? shareProblem : ''} />
        {shared && (
          <p className="rounded-lg bg-accent-soft px-3 py-2 text-xs text-accent">
            A monthly bill like electricity, internet, phone or rent? Log it under <a className="underline" href="/codb">CODB</a> instead, so missing months get flagged.
            {payer?.entity_id && <span className="mt-1 block">{name(payer.entity_id)} pays; the other businesses' shares are recorded as owed to it.</span>}
          </p>
        )}
        <ExpenseFields hideEntity v={v} set={(p) => setV({ ...v, ...p })} payerIsPersonal={payer?.ownership === 'personal'} />
        <Field label="Description (optional)"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        {payer && payer.entity_id && v.entity && !shared && payer.entity_id !== v.entity && (
          <p className="rounded-lg bg-accent-soft px-3 py-2 text-sm text-accent">
            {name(payer.entity_id)} is paying for {name(v.entity)}. Both ledgers will record the amount owed between them.
          </p>
        )}
        <ErrorNote error={save.error ?? sharedError} />
        {receiptError != null && (
          <div className="rounded-lg bg-attention-soft px-3 py-2 text-sm">
            The expense was saved, but the receipt could not be stored. You can add it from the expense list. <ErrorNote error={receiptError} />
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>{receiptError != null ? 'Close' : 'Cancel'}</Button>
          <Button type="submit" disabled={save.isPending || sharedSaving || !!shareProblem || receiptError != null || (!!receipt && receipt.size > MAX_BYTES)}>{save.isPending ? 'Saving…' : 'Save expense'}</Button>
        </DialogFooter>
      </form>}
    </Dialog>
  )
}
