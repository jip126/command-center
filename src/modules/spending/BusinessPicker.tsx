import { formatMoney } from '../../lib/money'
import { Input } from '../../ui/kit'
import type { LegalEntity } from '../entities/types'
import { notYetFormed } from '../entities/types'
import { customFromEqual, pickShares, type BusinessPick } from './businessPick'

/**
 * Checkboxes for whose cost an expense is: one business, several, or all. Only
 * businesses that existed on the expense date can be ticked; the others show when
 * they were formed (or that they aren't yet).
 */
export function BusinessPicker({ date, total, value, onChange, choices, problem, allowCustom = true }: {
  date: string
  total: bigint | null
  value: BusinessPick
  onChange: (p: BusinessPick) => void
  choices: LegalEntity[]
  problem?: string
  allowCustom?: boolean
}) {
  const shares = pickShares(value, total)
  const several = value.ids.length > 1
  const eligible = choices.filter((e) => !notYetFormed(e, date, choices))
  const order = (ids: string[]) => choices.map((e) => e.id).filter((id) => ids.includes(id))
  const toggle = (id: string) => {
    const ids = value.ids.includes(id) ? value.ids.filter((x) => x !== id) : order([...value.ids, id])
    onChange({ ids, custom: value.custom && ids.length > 1 ? customFromEqual({ ids, custom: null }, total) : null })
  }
  const allOn = eligible.length > 0 && eligible.every((e) => value.ids.includes(e.id))

  return (
    <div>
      <div className="mb-1.5 flex items-end justify-between gap-3">
        <span className="text-sm font-medium text-ink">Whose cost is this?</span>
        <div className="flex gap-3 text-sm">
          {eligible.length > 1 && (
            <button type="button" className="text-accent" onClick={() => onChange({ ids: allOn ? [] : eligible.map((e) => e.id), custom: null })}>
              {allOn ? 'Clear' : `All ${eligible.length} formed`}
            </button>
          )}
          {several && allowCustom && (
            <button type="button" className="text-accent"
              onClick={() => onChange({ ...value, custom: value.custom ? null : customFromEqual(value, total) })}>
              {value.custom ? 'Split equally' : 'Custom amounts'}
            </button>
          )}
        </div>
      </div>
      <ul className="divide-y divide-line rounded-lg border border-line text-sm">
        {choices.map((e) => {
          const on = value.ids.includes(e.id)
          const why = notYetFormed(e, date, choices)
          const share = shares.find((s) => s.id === e.id)
          return (
            <li key={e.id} className={`flex min-h-10 items-center gap-3 px-3 py-1.5 ${why && !on ? 'text-muted' : ''}`}>
              <label className={`flex flex-1 items-center gap-3 ${why && !on ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                <input type="checkbox" checked={on} disabled={!!why && !on} onChange={() => toggle(e.id)} />
                <span className="flex-1">{e.legal_name}</span>
                {why && <span className={`text-xs ${on ? 'text-problem' : 'text-muted'}`}>{why}</span>}
              </label>
              {on && several && (value.custom
                ? <div className="w-28 shrink-0"><Input className="text-right" inputMode="decimal" aria-label={`${e.legal_name} share`}
                    value={value.custom[e.id] ?? ''} onChange={(ev) => onChange({ ...value, custom: { ...value.custom, [e.id]: ev.target.value } })} /></div>
                : <span className="tabular w-28 shrink-0 text-right text-muted">{formatMoney(share?.cents ?? 0n)}</span>)}
            </li>
          )
        })}
        {choices.length === 0 && <li className="px-3 py-2 text-muted">No businesses yet.</li>}
      </ul>
      <p className="mt-1 text-xs text-muted">
        Tick one business, or several to share it. Only businesses formed by the expense date can be picked.
      </p>
      {problem && <p className="mt-1 text-sm text-problem">{problem}</p>}
    </div>
  )
}
