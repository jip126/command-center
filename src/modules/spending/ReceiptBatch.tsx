import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { today } from '../../lib/dates'
import { db, unwrap } from '../../lib/supabase'
import { allocate, formatMoney, parseMoney, sum } from '../../lib/money'
import { Badge, Button, Dialog, ErrorNote, Field, Input, Select } from '../../ui/kit'
import { formatBytes, MAX_BYTES, saveReceipt } from '../documents/api'
import { useEntities } from '../entities/api'
import { isAutoPersonal, isPersonalChoice, personalChoices, resolvePayFrom, useFinancialAccounts, useLedgerAccounts } from './api'
import { parseReceipt, type ReceiptItem } from './receipt'

type Draft = {
  key: string; file: File; state: 'reading' | 'ready' | 'saving' | 'saved' | 'failed'; progress: number
  amount: string; date: string; vendor: string; category: string; note: string
  items: ReceiptItem[]; lines: Line[] | null
}
type Line = { key: string; entity: string; category: string; amount: string; note: string }

const cents = (s: string): bigint | null => { try { const c = parseMoney(s); return c > 0n ? c : null } catch { return null } }
const dec = (c: bigint) => formatMoney(c).replace(/[$,]/g, '')

const LAST = 'cc.quickExpense.last'

/** Several receipts at once: each is read, becomes a draft row to check, and is saved with its receipt attached. */
export function ReceiptBatch({ defaultEntity, onClose }: { defaultEntity?: string; onClose: () => void }) {
  const qc = useQueryClient()
  const entities = useEntities()
  const accounts = useFinancialAccounts()
  const ledger = useLedgerAccounts()
  const last = JSON.parse(localStorage.getItem(LAST) ?? '{}') as { account?: string; entity?: string }
  const [entity, setEntity] = useState(defaultEntity ?? last.entity ?? '')
  const [payFrom, setPayFrom] = useState(last.account ?? '')
  const [treatment, setTreatment] = useState('')
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [error, setError] = useState<unknown>(null)
  const [saving, setSaving] = useState(false)
  const payer = accounts.data?.find((a) => a.id === payFrom)
  const personal = isPersonalChoice(payFrom) || payer?.ownership === 'personal'
  const categories = (ledger.data ?? []).filter((a) => a.entity_id === entity && a.account_type === 'expense')
  const ename = (id: string | null) => entities.data?.find((e) => e.id === id)?.legal_name ?? 'Personal'
  const update = (key: string, patch: Partial<Draft>) => setDrafts((ds) => ds.map((d) => (d.key === key ? { ...d, ...patch } : d)))

  async function addFiles(files: FileList | null) {
    if (!files?.length) return
    const added: Draft[] = [...files].map((file) => ({
      key: crypto.randomUUID(), file, state: file.size > MAX_BYTES ? 'failed' : 'reading', progress: 0,
      amount: '', date: '', vendor: '', category: '', items: [], lines: null, note: file.size > MAX_BYTES ? 'Over 50 MB, the storage limit per file.' : '',
    }))
    setDrafts((ds) => [...ds, ...added])
    const ocr = await import('./ocr').catch(() => null)
    // One at a time: the reader is heavy, and this keeps the page responsive.
    for (const d of added.filter((x) => x.state === 'reading')) {
      try {
        if (!ocr) throw new Error('The receipt reader did not load.')
        const g = parseReceipt(await ocr.extractReceiptText(d.file, () => {}, (p) => update(d.key, { progress: p })))
        update(d.key, { state: 'ready', amount: g.total ?? '', date: g.date ?? today(), vendor: g.vendor, items: g.items,
          note: g.total ? '' : 'Total not found. Enter it from the receipt.' })
      } catch {
        update(d.key, { state: 'ready', date: today(), note: "Couldn't read this one. Fill it in by hand." })
      }
    }
  }

  const problem = (d: Draft): string | null => {
    if (!d.date) return 'Enter the date'
    const total = cents(d.amount)
    if (total == null) return 'Enter the receipt total, like 12.99'
    if (!d.lines) return d.category ? null : 'Choose a category'
    if (d.lines.some((l) => !l.entity || !l.category)) return 'Choose a business and category for every line'
    if (d.lines.some((l) => cents(l.amount) == null)) return 'Enter an amount for every line'
    const left = total - sum(d.lines.map((l) => cents(l.amount)!))
    return left === 0n ? null : `Lines are ${formatMoney(left < 0n ? -left : left)} ${left > 0n ? 'short of' : 'over'} the total`
  }
  const categoriesFor = (e: string) => (ledger.data ?? []).filter((a) => a.entity_id === e && a.account_type === 'expense')
  function startSplit(d: Draft) {
    const base = d.items.length >= 2
      ? d.items.map((i) => ({ key: crypto.randomUUID(), entity, category: d.category, amount: i.amount, note: i.description }))
      : [{ key: crypto.randomUUID(), entity, category: d.category, amount: d.amount, note: '' }, { key: crypto.randomUUID(), entity, category: '', amount: '', note: '' }]
    update(d.key, { lines: base })
  }
  const setLine = (d: Draft, key: string, patch: Partial<Line>) =>
    update(d.key, { lines: d.lines!.map((l) => (l.key === key ? { ...l, ...patch } : l)) })
  /** Spreads tax, tip or any difference across the lines in proportion to their amounts. */
  function spread(d: Draft) {
    const total = cents(d.amount)
    const amts = d.lines!.map((l) => cents(l.amount))
    if (total == null || amts.some((a) => a == null)) return
    const left = total - sum(amts as bigint[])
    const extra = allocate(left, amts as bigint[])
    update(d.key, { lines: d.lines!.map((l, i) => ({ ...l, amount: dec(amts[i]! + extra[i]) })) })
  }
  const ready = drafts.filter((d) => d.state === 'ready')
  const canSave = !!entity && !!payFrom && (!personal || !!treatment) && ready.length > 0 && ready.every((d) => !problem(d))

  async function saveAll() {
    setSaving(true)
    setError(null)
    let account: string
    try { account = await resolvePayFrom(payFrom, accounts.data ?? []) } catch (e) { setSaving(false); return setError(e) }
    for (const d of ready) {
      update(d.key, { state: 'saving' })
      try {
        // Each business on the receipt keeps its own copy of the receipt, attached to its lines.
        const byEntity = new Map<string, string[]>()
        if (d.lines) {
          const ids = await unwrap<string[]>(db().rpc('record_split_expense', {
            p_account: account, p_date: d.date, p_description: d.vendor.trim() || d.file.name,
            p_lines: d.lines.map((l) => ({ entity: l.entity, expense_account: l.category, amount_minor: cents(l.amount)!.toString(), notes: l.note || null })),
            p_vendor: d.vendor.trim() || null, p_owner_treatment: personal ? treatment : null,
          }))
          d.lines.forEach((l, i) => byEntity.set(l.entity, [...(byEntity.get(l.entity) ?? []), ids[i]]))
        } else {
          const detail = await unwrap<string>(db().rpc('record_manual_expense', {
            p_account: account, p_date: d.date, p_amount_minor: parseMoney(d.amount).toString(),
            p_description: d.vendor.trim() || d.file.name, p_entity: entity, p_expense_account: d.category, p_product: null,
            p_vendor: d.vendor.trim() || null, p_owner_treatment: personal ? treatment : null, p_tax_label: null, p_notes: null,
            p_is_recurring: false,
          }))
          byEntity.set(entity, [detail])
        }
        try {
          for (const [e, ids] of byEntity) await saveReceipt(e, ids, d.file, `Receipt: ${d.vendor.trim() || d.date}`, d.date)
          update(d.key, { state: 'saved', note: '' })
        } catch {
          update(d.key, { state: 'saved', note: 'Expense saved, but the receipt could not be stored. Add it from the expense list.' })
        }
      } catch (e) {
        update(d.key, { state: 'ready', note: e instanceof Error ? e.message : 'Could not save' })
        setError(e)
      }
    }
    localStorage.setItem(LAST, JSON.stringify({ account: payFrom, entity }))
    for (const k of ['expenses', 'transactions', 'documents', 'financial_accounts']) void qc.invalidateQueries({ queryKey: [k] })
    setSaving(false)
  }

  const allDone = drafts.length > 0 && drafts.every((d) => d.state === 'saved' || d.state === 'failed')

  return (
    <Dialog open title="Scan receipts" onClose={onClose} wide>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <Field label="Whose costs are these?">
            <Select value={entity} onChange={(e) => { setEntity(e.target.value); setDrafts((ds) => ds.map((d) => ({ ...d, category: '' }))) }}
              options={[['', 'Choose a business…'], ...(entities.data ?? []).map((x) => [x.id, x.legal_name] as const)]} />
          </Field>
          <Field label="Paid from">
            <Select value={payFrom} onChange={(e) => setPayFrom(e.target.value)}
              options={[['', 'Choose…'], ...personalChoices, ...(accounts.data ?? []).filter((a) => a.is_active && !isAutoPersonal(a))
                .map((a) => [a.id, `${a.nickname}${a.mask ? ` ··${a.mask}` : ''} (${ename(a.entity_id)})`] as const)]} />
          </Field>
          {personal && (
            <div className="col-span-2">
              <Field label="You paid these personally. How should the business record them?">
                <Select value={treatment} onChange={(e) => setTreatment(e.target.value)}
                  options={[['', 'Choose…'], ['contribution', 'Owner contribution (money put into the business)'], ['due_to_owner', 'Owed back to me (reimbursement or loan)']]} />
              </Field>
            </div>
          )}
        </div>

        <label className="flex cursor-pointer flex-col items-center rounded-xl border border-dashed border-line bg-page px-4 py-5 text-center text-sm hover:border-accent">
          <span className="font-medium text-accent">Choose receipts</span>
          <span className="text-muted">Select several photos, images or PDFs at once. They're read on this device.</span>
          <input type="file" multiple accept="image/*,application/pdf" className="sr-only" onChange={(e) => { void addFiles(e.target.files); e.target.value = '' }} />
        </label>

        {drafts.length > 0 && (
          <div className="max-h-[50vh] space-y-2 overflow-y-auto">
            {drafts.map((d) => {
              const p = d.state === 'ready' ? problem(d) : null
              const locked = d.state !== 'ready'
              return (
                <div key={d.key} className="rounded-xl border border-line p-3">
                  <div className="mb-2 flex items-center justify-between gap-2 text-sm">
                    <span className="truncate font-medium">{d.file.name} <span className="font-normal text-muted">{formatBytes(d.file.size)}</span></span>
                    {d.state === 'reading' && <Badge>Reading {d.progress > 0 ? `${d.progress}%` : '…'}</Badge>}
                    {d.state === 'saving' && <Badge tone="accent">Saving…</Badge>}
                    {d.state === 'saved' && <Badge tone="good">Saved</Badge>}
                    {d.state === 'failed' && <Badge tone="problem">Skipped</Badge>}
                    {d.state === 'ready' && <button className="text-muted hover:text-problem" onClick={() => setDrafts((ds) => ds.filter((x) => x.key !== d.key))}>Remove</button>}
                  </div>
                  {d.state !== 'failed' && (
                    <div className="grid grid-cols-[7rem_9rem_1fr_1fr] gap-2">
                      <Input aria-label="Amount" inputMode="decimal" className="tabular" placeholder="0.00" disabled={locked} value={d.amount} onChange={(e) => update(d.key, { amount: e.target.value })} />
                      <Input aria-label="Date" type="date" disabled={locked} value={d.date} onChange={(e) => update(d.key, { date: e.target.value })} />
                      <Input aria-label="Vendor" placeholder="Vendor" disabled={locked} value={d.vendor} onChange={(e) => update(d.key, { vendor: e.target.value })} />
                      {d.lines ? <span className="self-center text-sm text-muted">Split into {d.lines.length} lines</span> : (
                        <Select aria-label="Category" disabled={locked || !entity} value={d.category} onChange={(e) => update(d.key, { category: e.target.value })}
                          options={[['', 'Category…'], ...categories.map((a) => [a.id, a.name] as const)]} />
                      )}
                    </div>
                  )}
                  {d.state === 'ready' && !d.lines && (
                    <button className="mt-2 text-sm text-accent" disabled={!entity} onClick={() => startSplit(d)}>
                      Split into lines{d.items.length >= 2 ? ` (${d.items.length} items found)` : ''}
                    </button>
                  )}
                  {d.lines && (
                    <div className="mt-3 space-y-2 rounded-lg bg-page p-3">
                      {d.lines.map((l) => (
                        <div key={l.key} className="grid grid-cols-[1fr_1fr_1fr_6rem_auto] gap-2">
                          <Input aria-label="Line description" placeholder="What it was" disabled={locked} value={l.note} onChange={(e) => setLine(d, l.key, { note: e.target.value })} />
                          <Select aria-label="Business" disabled={locked} value={l.entity} onChange={(e) => setLine(d, l.key, { entity: e.target.value, category: '' })}
                            options={(entities.data ?? []).map((x) => [x.id, x.legal_name] as const)} />
                          <Select aria-label="Line category" disabled={locked} value={l.category} onChange={(e) => setLine(d, l.key, { category: e.target.value })}
                            options={[['', 'Category…'], ...categoriesFor(l.entity).map((a) => [a.id, a.name] as const)]} />
                          <Input aria-label="Line amount" inputMode="decimal" className="tabular" disabled={locked} value={l.amount} onChange={(e) => setLine(d, l.key, { amount: e.target.value })} />
                          <button className="px-1 text-muted hover:text-problem" aria-label="Remove line" disabled={locked}
                            onClick={() => { const rest = d.lines!.filter((x) => x.key !== l.key); update(d.key, { lines: rest.length >= 2 ? rest : null }) }}>×</button>
                        </div>
                      ))}
                      {d.state === 'ready' && (
                        <div className="flex flex-wrap gap-4 text-sm">
                          <button className="text-accent" onClick={() => update(d.key, { lines: [...d.lines!, { key: crypto.randomUUID(), entity, category: '', amount: '', note: '' }] })}>Add line</button>
                          <button className="text-accent" onClick={() => spread(d)}>Spread tax, tip and the rest across lines</button>
                          <button className="text-muted" onClick={() => update(d.key, { lines: null })}>Don't split</button>
                        </div>
                      )}
                      {d.lines.some((l) => l.entity !== entity) && (
                        <p className="text-xs text-muted">Lines for another business are recorded as that business's expense, paid on its behalf. Both ledgers record the amount owed between them.</p>
                      )}
                    </div>
                  )}
                  {(d.note || p) && <p className={`mt-1 text-xs ${d.state === 'saved' && !d.note ? 'text-good' : 'text-attention'}`}>{d.note || p}</p>}
                </div>
              )
            })}
          </div>
        )}
        <ErrorNote error={error} />
        <div className="flex items-center justify-between">
          <span className="text-sm text-muted">{drafts.filter((d) => d.state === 'saved').length} of {drafts.length} saved</span>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>{allDone ? 'Done' : 'Close'}</Button>
            {!allDone && <Button disabled={!canSave || saving || drafts.some((d) => d.state === 'reading')} onClick={() => void saveAll()}>
              {saving ? 'Saving…' : `Save ${ready.length} expense${ready.length === 1 ? '' : 's'}`}
            </Button>}
          </div>
        </div>
      </div>
    </Dialog>
  )
}
