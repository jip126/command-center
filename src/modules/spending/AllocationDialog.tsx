import { useState } from 'react'
import { allocate, formatMoney, parseMoney, sum } from '../../lib/money'
import { Button, Dialog, ErrorNote, Input, Select } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { useAllocation, useProducts, useSaveAllocation } from './api'

type Method = 'equal' | 'percentage' | 'fixed' | 'usage'
type Row = { entity: string; product: string; value: string }

const methods = [
  ['equal', 'Split equally'], ['percentage', 'By percentage'], ['fixed', 'Fixed amounts'], ['usage', 'By usage'],
] as const

/** Reads "33.33" as 3333 hundredths. Reuses the money parser so no floats are involved. */
function hundredths(text: string): bigint {
  const v = parseMoney(text || '0')
  if (v < 0n) throw new Error('Values cannot be negative')
  return v
}

function compute(method: Method, total: bigint, rows: Row[]): { amounts: bigint[] | null; problem: string } {
  if (rows.length === 0) return { amounts: null, problem: 'Add at least one line.' }
  try {
    if (method === 'equal') return { amounts: allocate(total, rows.map(() => 1n)), problem: '' }
    const values = rows.map((r) => hundredths(r.value))
    if (method === 'fixed') {
      const diff = total - sum(values)
      return diff === 0n
        ? { amounts: values, problem: '' }
        : { amounts: values, problem: `Amounts must add up to ${formatMoney(total)} (${formatMoney(diff < 0n ? -diff : diff)} ${diff > 0n ? 'left' : 'over'}).` }
    }
    if (method === 'percentage' && sum(values) !== 10000n) {
      return { amounts: null, problem: `Percentages add up to ${formatMoney(sum(values)).replace('$', '')}%, not 100%.` }
    }
    return { amounts: allocate(total, values), problem: '' }
  } catch (e) {
    return { amounts: null, problem: e instanceof Error ? e.message : 'Check the values.' }
  }
}

export function AllocationDialog({ transaction, subscription, total, onClose }: {
  transaction?: string; subscription?: string; total: bigint; onClose: () => void
}) {
  const existing = useAllocation({ transaction, subscription })
  const entities = useEntities()
  const products = useProducts()
  const save = useSaveAllocation()
  const [edited, setEdited] = useState<{ method: Method; rows: Row[] } | null>(null)

  // Until the user edits, show what is saved (or a two-way equal split to start from).
  const saved = existing.data
  const state = edited ?? (saved
    ? {
        method: saved.method as Method,
        rows: saved.allocation_lines.map((l) => ({
          entity: l.entity_id, product: l.product_id ?? '',
          value: saved.method === 'fixed' ? formatMoney(BigInt(l.amount_minor)).replace('$', '') : String(l.weight ?? ''),
        })),
      }
    : { method: 'equal' as Method, rows: [{ entity: '', product: '', value: '' }, { entity: '', product: '', value: '' }] })
  const set = (next: Partial<{ method: Method; rows: Row[] }>) => setEdited({ ...state, ...next })
  const setRow = (i: number, patch: Partial<Row>) => set({ rows: state.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) })

  const { amounts, problem } = compute(state.method, total, state.rows)
  const missing = state.rows.some((r) => !r.entity)
  const keys = state.rows.map((r) => `${r.entity}|${r.product}`)
  const duplicate = new Set(keys).size !== keys.length

  async function submit() {
    if (!amounts) return
    await save.mutateAsync({
      transaction, subscription, method: state.method, total,
      lines: state.rows.map((r, i) => ({
        entity_id: r.entity, product_id: r.product || null, amount_minor: amounts[i].toString(),
        weight: state.method === 'percentage' || state.method === 'usage' ? r.value : null,
      })),
    })
    onClose()
  }

  const entityOptions = [['', 'Choose business'] as const, ...(entities.data ?? []).map((e) => [e.id, e.legal_name] as const)]

  return (
    <Dialog open title={`Split ${formatMoney(total)}`} onClose={onClose}>
      <p className="mb-4 text-sm text-muted">
        A split is a management view of who benefits. It does not change the books, which stay with the business that paid.
      </p>
      <Select className="mb-4" value={state.method} onChange={(e) => set({ method: e.target.value as Method })} options={methods} />
      <div className="space-y-2">
        {state.rows.map((r, i) => {
          const productOptions = [['', 'Any product'] as const,
            ...(products.data ?? []).filter((p) => p.entity_id === r.entity).map((p) => [p.id, p.name] as const)]
          return (
            <div key={i} className="flex items-center gap-2">
              <Select className="flex-1" value={r.entity} onChange={(e) => setRow(i, { entity: e.target.value, product: '' })} options={entityOptions} />
              <Select className="w-40" value={r.product} onChange={(e) => setRow(i, { product: e.target.value })} options={productOptions} />
              {state.method !== 'equal' && (
                <Input className="w-24 text-right tabular" inputMode="decimal" value={r.value}
                  placeholder={state.method === 'percentage' ? '%' : state.method === 'fixed' ? '0.00' : 'units'}
                  onChange={(e) => setRow(i, { value: e.target.value })} />
              )}
              <span className="w-24 text-right tabular text-sm">{amounts ? formatMoney(amounts[i]) : '—'}</span>
              <button className="px-1 text-muted hover:text-problem" aria-label="Remove line"
                onClick={() => set({ rows: state.rows.filter((_, j) => j !== i) })}>×</button>
            </div>
          )
        })}
      </div>
      <Button variant="quiet" className="mt-2" onClick={() => set({ rows: [...state.rows, { entity: '', product: '', value: '' }] })}>
        Add line
      </Button>
      {(problem || duplicate) && <p className="mt-3 text-sm text-problem">{duplicate ? 'Each business and product pair can appear once.' : problem}</p>}
      <ErrorNote error={save.error} />
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button disabled={!amounts || !!problem || missing || duplicate || save.isPending} onClick={() => void submit()}>
          {save.isPending ? 'Saving…' : 'Save split'}
        </Button>
      </div>
    </Dialog>
  )
}
