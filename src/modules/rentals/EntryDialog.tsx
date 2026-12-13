import { type FormEvent, useState } from 'react'
import { today } from '../../lib/dates'
import { formatMoney, parseMoney, sum, toDecimal } from '../../lib/money'
import { Button, Dialog, DialogFooter, ErrorNote, Field, Input } from '../../ui/kit'
import { ReceiptPicker } from '../spending/ReceiptPicker'
import { categoryGroups, categoryOf, receiptOptional } from './categories'
import { openReceipt, useSaveEntries, useVoidEntries, type RentalBill, type RentalEntry, type RentalProperty } from './api'

const money = (v: string) => { try { return v.trim() ? parseMoney(v) : null } catch { return null } }
const firstOfMonth = (d: string) => `${d.slice(0, 7)}-01`

/** Log or change one income or expense entry for the property. */
export function EntryDialog({ property, bills, entry, preset, onClose }: {
  property: RentalProperty; bills: RentalBill[]; entry?: RentalEntry
  preset?: { category?: string; bill?: RentalBill; period?: string; amount?: number | null }
  onClose: () => void
}) {
  const save = useSaveEntries()
  const remove = useVoidEntries()
  const bill = preset?.bill
  const [date, setDate] = useState(entry?.entry_date ?? today())
  const [category, setCategory] = useState(entry?.category ?? bill?.category ?? preset?.category ?? 'rent')
  const [billId, setBillId] = useState(entry?.bill_id ?? bill?.id ?? '')
  const [period, setPeriod] = useState((entry?.period_month ?? preset?.period ?? firstOfMonth(today())).slice(0, 7))
  const initialAmount = entry?.amount_minor ?? preset?.amount ?? bill?.usual_amount_minor
    ?? (category === 'rent' ? property.monthly_rent_minor : null)
  const [amount, setAmount] = useState(initialAmount != null ? toDecimal(BigInt(initialAmount)) : '')
  const [payee, setPayee] = useState(entry?.payee ?? bill?.vendor ?? '')
  const [memo, setMemo] = useState(entry?.memo ?? (bill ? bill.name : ''))
  const [file, setFile] = useState<File | null>(null)
  const cents = money(amount)
  const linked = bills.find((b) => b.id === billId)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!cents || cents <= 0n) return
    await save.mutateAsync({ file, rows: [{
      id: entry?.id, property_id: property.id, entry_date: date, category, amount_minor: cents,
      payee: payee.trim() || null, memo: memo.trim() || null, bill_id: billId || null,
      period_month: billId || category === 'rent' ? `${period}-01` : null,
    }] })
    onClose()
  }

  return (
    <Dialog open title={entry ? 'Change entry' : 'Log income or expense'} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="What is it?">
            <select value={category} onChange={(e) => setCategory(e.target.value)}
              className="w-full rounded-lg border border-line bg-page px-3 py-2 text-[0.95rem] outline-none focus:border-accent focus:bg-card">
              {categoryGroups.map(([g, list]) => (
                <optgroup key={g} label={g}>{list.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}</optgroup>
              ))}
            </select>
            {categoryOf(category)?.hint && <span className="mt-1 block text-xs text-muted">{categoryOf(category)!.hint}</span>}
          </Field>
          <Field label="Amount">
            <Input inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
            {amount && !cents && <span className="mt-1 block text-xs text-problem">Enter an amount like 125.40</span>}
          </Field>
          <Field label="Date paid or received"><Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          {bills.length > 0 && categoryOf(category)?.kind === 'expense' && (
            <Field label="Usual bill" hint="Ties the payment to a monthly bill so missing months show up.">
              <select value={billId} onChange={(e) => {
                setBillId(e.target.value)
                const b = bills.find((x) => x.id === e.target.value)
                if (b) { setCategory(b.category); if (!payee) setPayee(b.vendor ?? ''); if (!memo) setMemo(b.name) }
              }} className="w-full rounded-lg border border-line bg-page px-3 py-2 text-[0.95rem] outline-none focus:border-accent focus:bg-card">
                <option value="">None</option>
                {bills.filter((b) => b.active || b.id === billId).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </Field>
          )}
          {(linked || category === 'rent') && (
            <Field label={category === 'rent' ? 'Rent for month' : 'Bill covers month'}>
              <Input type="month" required value={period} onChange={(e) => setPeriod(e.target.value)} />
            </Field>
          )}
          <Field label={categoryOf(category)?.kind === 'income' ? 'From' : 'Paid to'}>
            <Input value={payee} onChange={(e) => setPayee(e.target.value)} placeholder={categoryOf(category)?.kind === 'income' ? 'Tenant' : 'Company or person'} />
          </Field>
          <Field label="Note"><Input value={memo} onChange={(e) => setMemo(e.target.value)} /></Field>
        </div>
        {entry?.receipt_path && !file && (
          <p className="text-sm">Receipt on file: <button type="button" className="text-accent hover:underline"
            onClick={() => void openReceipt(entry.receipt_path!, entry.receipt_name ?? 'receipt')}>{entry.receipt_name}</button></p>
        )}
        <ReceiptPicker file={file} onFile={setFile} title={entry?.receipt_path ? 'Replace the receipt' : receiptOptional(category) ? 'Attach a receipt or statement (optional)' : 'Attach the receipt or bill'}
          onGuess={(g) => {
            if (g.total && !amount) setAmount(g.total)
            if (g.date) setDate(g.date)
            if (g.vendor && !payee) setPayee(g.vendor)
          }} />
        <ErrorNote error={save.error ?? remove.error} />
        <DialogFooter>
          {entry && <Button variant="quiet" className="mr-auto" onClick={() => {
            if (confirm('Remove this entry? It stops counting everywhere.')) void remove.mutateAsync([entry.id]).then(onClose)
          }}>Remove</Button>}
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!cents || cents <= 0n || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

/** One mortgage payment, split into interest (deductible), principal and escrow (not). */
export function MortgageDialog({ property, group, onClose }: { property: RentalProperty; group?: RentalEntry[]; onClose: () => void }) {
  const save = useSaveEntries()
  const remove = useVoidEntries()
  const find = (c: string) => group?.find((g) => g.category === c)
  const init = (c: string) => { const g = find(c); return g ? toDecimal(BigInt(g.amount_minor)) : '' }
  const [date, setDate] = useState(group?.[0]?.entry_date ?? today())
  const [interest, setInterest] = useState(init('mortgage_interest'))
  const [principal, setPrincipal] = useState(init('mortgage_principal'))
  const [escrow, setEscrow] = useState(init('escrow'))
  const [file, setFile] = useState<File | null>(null)
  const parts = [['mortgage_interest', interest], ['mortgage_principal', principal], ['escrow', escrow]] as const
  const valid = parts.every(([, v]) => !v.trim() || money(v) !== null) && parts.some(([, v]) => (money(v) ?? 0n) > 0n)
  const total = sum(parts.map(([, v]) => money(v) ?? 0n))
  const expected = property.mortgage_payment_minor != null ? BigInt(property.mortgage_payment_minor) : null

  async function submit(e: FormEvent) {
    e.preventDefault()
    const groupId = group?.[0]?.group_id ?? crypto.randomUUID()
    const keep = parts.filter(([, v]) => (money(v) ?? 0n) > 0n)
    const drop = (group ?? []).filter((g) => !keep.some(([c]) => c === g.category)).map((g) => g.id)
    if (drop.length) await remove.mutateAsync(drop)
    await save.mutateAsync({ file, rows: keep.map(([c, v]) => ({
      id: find(c)?.id, property_id: property.id, entry_date: date, category: c, amount_minor: money(v)!,
      payee: property.mortgage_lender, memo: 'Mortgage payment', group_id: groupId,
    })) })
    onClose()
  }

  return (
    <Dialog open title={group ? 'Change mortgage payment' : 'Log a mortgage payment'} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <p className="text-sm text-muted">Use the split from the monthly statement{property.mortgage_lender ? ` from ${property.mortgage_lender}` : ''}.
          Only interest is a rental expense; principal pays down the loan and escrow counts when the lender pays the taxes and insurance.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Date paid"><Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Interest"><Input inputMode="decimal" value={interest} onChange={(e) => setInterest(e.target.value)} placeholder="0.00" /></Field>
          <Field label="Principal"><Input inputMode="decimal" value={principal} onChange={(e) => setPrincipal(e.target.value)} placeholder="0.00" /></Field>
          <Field label="Escrow (taxes and insurance)"><Input inputMode="decimal" value={escrow} onChange={(e) => setEscrow(e.target.value)} placeholder="0.00" /></Field>
        </div>
        <p className="text-sm">Total payment: <span className="tabular font-medium">{formatMoney(total)}</span>
          {expected != null && total > 0n && total !== expected && <span className="ml-2 text-attention">Usual payment is {formatMoney(expected)}</span>}</p>
        <ReceiptPicker file={file} onFile={setFile} onGuess={() => {}} title="Attach the statement (optional)" />
        <ErrorNote error={save.error ?? remove.error} />
        <DialogFooter>
          {group && <Button variant="quiet" className="mr-auto" onClick={() => {
            if (confirm('Remove this mortgage payment?')) void remove.mutateAsync(group.map((g) => g.id)).then(onClose)
          }}>Remove</Button>}
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!valid || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}
