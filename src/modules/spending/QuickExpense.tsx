import { useState, type FormEvent } from 'react'
import { allocate, formatMoney, parseMoney, sum, toDecimal } from '../../lib/money'
import { db, unwrap } from '../../lib/supabase'
import { useQueryClient } from '@tanstack/react-query'
import { today } from '../../lib/dates'
import { Button, Dialog, DialogFooter, ErrorNote, Field, Input, Select } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { markSharedExpense, isAutoPersonal, isPersonalChoice, personalChoices, resolvePayFrom, useFinancialAccounts, useLedgerAccounts, useManualExpense } from './api'
import { ExpenseFields, SHARED, type ExpenseFieldValues } from './ExpenseFields'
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
  const [v, setV] = useState<ExpenseFieldValues>({ entity: defaultEntity ?? last.entity ?? '', expenseAccount: '', product: '', vendor: '', ownerTreatment: '' })
  const [mode, setMode] = useState<QuickMode>(initialMode)
  const [amountError, setAmountError] = useState('')
  const [receipt, setReceipt] = useState<File | null>(null)
  const [receiptError, setReceiptError] = useState<unknown>(null)
  const ledger = useLedgerAccounts()
  const qc = useQueryClient()
  const [sharedSaving, setSharedSaving] = useState(false)
  const [sharedError, setSharedError] = useState<unknown>(null)
  // Shared expense: which businesses share it, and (optionally) custom amounts.
  // Businesses with no expense categories of their own (none expected, but a holding
  // company could be set up that way) can't take a share.
  const hasChart = (id: string) => !ledger.data || ledger.data.some((a) => a.entity_id === id && a.account_type === 'expense')
  const sharers = (entities.data ?? []).filter((e) => e.stage !== 'closed' && e.stage !== 'closing' && hasChart(e.id))
  const [left, setLeft] = useState<Set<string>>(new Set())
  const [custom, setCustom] = useState<Record<string, string> | null>(null)
  const [picking, setPicking] = useState(false)
  const shared = v.entity === SHARED
  const included = sharers.filter((e) => !left.has(e.id))
  const total = (() => { try { const c = parseMoney(f.amount); return c > 0n ? c : null } catch { return null } })()
  const equal = total ? allocate(total, included.map(() => 1n)) : included.map(() => 0n)
  const shareOf = (id: string, i: number) => {
    if (!custom) return equal[i] ?? 0n
    try { return parseMoney(custom[id] ?? '0') } catch { return -1n }
  }
  const shares = included.map((e, i) => shareOf(e.id, i))
  const shareTotal = sum(shares.filter((x) => x >= 0n))
  const shareProblem = !shared ? '' : included.length === 0 ? 'Pick at least one business to share it.'
    : shares.some((x) => x < 0n) ? 'Check the amounts.'
    : total && shareTotal !== total ? `The shares add up to ${formatMoney(shareTotal)}, not ${formatMoney(total)}.` : ''
  const payer = isPersonalChoice(f.account)
    ? { ownership: 'personal' as const, entity_id: null }
    : accounts.data?.find((a) => a.id === f.account)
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
    let account: string
    try { account = await resolvePayFrom(f.account, accounts.data ?? []) } catch (err) { return setSharedError(err) }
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
      const amounts = included.map((e, i) => (custom ? shareOf(e.id, i) : allocate(cents, included.map(() => 1n))[i]))
      const lines = included.map((e, i) => {
        const acct = ledger.data?.find((a) => a.entity_id === e.id && a.code === v.expenseAccount)
        if (!acct) throw new Error(`${e.legal_name} has no category with code ${v.expenseAccount}.`)
        return { entity: e.id, expense_account: acct.id, amount_minor: amounts[i].toString() }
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
        <ExpenseFields v={v} set={(p) => { if (p.entity === SHARED && v.entity !== SHARED) { setLeft(new Set()); setPicking(true) } setV({ ...v, ...p }) }} payerIsPersonal={payer?.ownership === 'personal'} allowShared={sharers.length > 1} />
        {shared && (
          <p className="rounded-lg bg-accent-soft px-3 py-2 text-sm text-accent">
            Shared by {included.length === sharers.length ? 'all businesses' : included.map((e) => e.legal_name).join(', ') || 'no one yet'}.{' '}
            <button type="button" className="underline" onClick={() => setPicking(true)}>Change</button>
            <span className="mt-1 block text-xs text-muted">A monthly bill like electricity, internet, phone or rent? Log it under <a className="underline" href="/codb">CODB</a> instead, so missing months get flagged.</span>
            {shareProblem && <span className="block text-problem">{shareProblem}</span>}
          </p>
        )}
        <Dialog open={picking} title="Who does this expense apply to?" onClose={() => setPicking(false)}>
          <div>
            <div className="mb-2 flex items-center justify-between text-sm">
              <span className="text-muted">All businesses are selected to start. Untick any it doesn't apply to.</span>
              <button type="button" className="text-accent" onClick={() => setCustom(custom ? null
                : Object.fromEntries(included.map((e, i) => [e.id, toDecimal(equal[i] ?? 0n)])))}>{custom ? 'Split equally' : 'Custom amounts'}</button>
            </div>
            <ul className="space-y-1.5 text-sm">
              {sharers.map((e) => {
                const i = included.findIndex((x) => x.id === e.id)
                return (
                  <li key={e.id} className="flex items-center gap-3">
                    <input type="checkbox" checked={i >= 0} onChange={() => {
                      const n = new Set(left); if (n.has(e.id)) n.delete(e.id); else n.add(e.id); setLeft(n)
                    }} />
                    <span className="flex-1">{e.legal_name}</span>
                    {i >= 0 && (custom
                      ? <Input className="w-28 text-right" inputMode="decimal" value={custom[e.id] ?? ''} onChange={(ev) => setCustom({ ...custom, [e.id]: ev.target.value })} />
                      : <span className="tabular w-28 text-right text-muted">{formatMoney(equal[i] ?? 0n)}</span>)}
                  </li>
                )
              })}
            </ul>
            {shareProblem && <p className="mt-2 text-sm text-problem">{shareProblem}</p>}
            {payer?.entity_id && <p className="mt-2 text-xs text-muted">{name(payer.entity_id)} pays; the other businesses' shares are recorded as owed to it.</p>}
          </div>
          <div className="mt-4 flex justify-end"><Button type="button" onClick={() => setPicking(false)} disabled={included.length === 0}>Done</Button></div>
        </Dialog>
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
