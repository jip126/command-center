import { useId } from 'react'
import type { LegalEntity } from '../entities/types'
import { notYetFormed } from '../entities/types'

/**
 * The list of businesses to choose whose cost an expense is. Exactly one can be
 * chosen (Patrick 2026-12-15: an expense belongs to one business). Only businesses
 * that existed on the expense date can be chosen; the others show when they were
 * formed (or that they aren't yet).
 */
export function BusinessPicker({ date, value, onChange, choices, problem, label = 'Whose cost is this?' }: {
  date: string
  value: string
  onChange: (id: string) => void
  choices: LegalEntity[]
  problem?: string
  label?: string
}) {
  const group = useId()
  return (
    <div role="radiogroup" aria-label={label}>
      <span className="mb-1.5 block text-sm font-medium text-ink">{label}</span>
      <ul className="divide-y divide-line rounded-lg border border-line text-sm">
        {choices.map((e) => {
          const on = value === e.id
          const why = notYetFormed(e, date, choices)
          return (
            <li key={e.id} className={`flex min-h-10 items-center gap-3 px-3 py-1.5 ${on ? 'bg-accent-soft' : ''} ${why && !on ? 'text-muted' : ''}`}>
              <label className={`flex flex-1 items-center gap-3 ${why && !on ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                <input type="radio" name={group} checked={on} disabled={!!why && !on} onChange={() => onChange(e.id)}
                  className="accent-[var(--color-accent)]" />
                <span className="flex-1">{e.legal_name}</span>
                {why && <span className={`text-xs ${on ? 'text-problem' : 'text-muted'}`}>{why}</span>}
              </label>
            </li>
          )
        })}
        {choices.length === 0 && <li className="px-3 py-2 text-muted">No businesses yet.</li>}
      </ul>
      <p className="mt-1 text-xs text-muted">Each expense belongs to one business. Only businesses formed by the expense date can be picked.</p>
      {problem && <p className="mt-1 text-sm text-problem">{problem}</p>}
    </div>
  )
}
