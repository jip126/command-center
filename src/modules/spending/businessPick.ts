/**
 * Which business an expense goes to. Every expense belongs to exactly one business
 * (Patrick 2026-12-15): nothing is split or shared across businesses.
 */

/**
 * What stops the pick from being saved, or ''. `reason` says why a business
 * can't take the expense on its date (null when it can).
 */
export function pickProblem(id: string, reason: (id: string) => string | null, name: (id: string) => string): string {
  if (!id) return 'Pick a business.'
  const why = reason(id)
  if (why) return `${name(id)} can't take an expense on this date (${why.toLowerCase()}). Pick another business or change the date.`
  return ''
}

type LedgerAccount = { id: string; entity_id: string; code: string }

/** Keeps the chosen category (by its code) when the business changes. */
export function carryCategory(next: string, current: string, ledger: LedgerAccount[]): string {
  if (!current || !next) return ''
  const code = ledger.find((a) => a.id === current)?.code
  if (!code) return ''
  return ledger.find((a) => a.entity_id === next && a.code === code)?.id ?? ''
}
