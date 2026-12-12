import { allocate, formatMoney, parseMoney, sum, toDecimal } from '../../lib/money'

/** The "Whose cost is this?" value meaning several businesses share it. */
export const SHARED = 'shared'

/**
 * Which businesses an expense goes to (Patrick 2026-12-12): one, several or all,
 * picked with checkboxes. With more than one, the amount is split equally unless
 * custom amounts are typed.
 */
export type BusinessPick = { ids: string[]; custom: Record<string, string> | null }

export const emptyPick: BusinessPick = { ids: [], custom: null }

/** The ExpenseFields entity value for a pick: '', one business id, or SHARED. */
export const entityValue = (p: BusinessPick) => (p.ids.length === 0 ? '' : p.ids.length === 1 ? p.ids[0] : SHARED)

/** Each picked business's share; -1n marks a custom amount that can't be read. */
export function pickShares(p: BusinessPick, total: bigint | null): { id: string; cents: bigint }[] {
  if (p.ids.length === 0) return []
  if (!p.custom || p.ids.length === 1) {
    const parts = total ? allocate(total, p.ids.map(() => 1n)) : p.ids.map(() => 0n)
    return p.ids.map((id, i) => ({ id, cents: parts[i] }))
  }
  return p.ids.map((id) => {
    try { return { id, cents: parseMoney(p.custom?.[id] ?? '0') } } catch { return { id, cents: -1n } }
  })
}

/** Custom amounts that start from the equal split. */
export const customFromEqual = (p: BusinessPick, total: bigint | null): Record<string, string> =>
  Object.fromEntries(pickShares({ ...p, custom: null }, total).map((s) => [s.id, toDecimal(s.cents)]))

/**
 * What stops the pick from being saved, or ''. `reason` says why a business
 * can't take the expense on its date (null when it can).
 */
export function pickProblem(p: BusinessPick, total: bigint | null, reason: (id: string) => string | null,
                            name: (id: string) => string): string {
  if (p.ids.length === 0) return 'Pick at least one business.'
  const early = p.ids.find((id) => reason(id))
  if (early) return `${name(early)} can't take an expense on this date (${reason(early)!.toLowerCase()}). Untick it or change the date.`
  const shares = pickShares(p, total)
  if (shares.some((s) => s.cents < 0n)) return 'Check the amounts.'
  if (p.custom && p.ids.length > 1 && shares.some((s) => s.cents === 0n)) return 'Each business needs an amount, or untick it.'
  const t = sum(shares.map((s) => s.cents))
  if (total && p.custom && p.ids.length > 1 && t !== total) return `The shares add up to ${formatMoney(t)}, not ${formatMoney(total)}.`
  return ''
}

type LedgerAccount = { id: string; entity_id: string; code: string }

/**
 * Keeps the chosen category when the businesses change. One business uses its own
 * account id; a shared cost uses the category code that every business has.
 */
export function carryCategory(prev: string, next: string, current: string, ledger: LedgerAccount[]): string {
  if (!current || !next) return ''
  const code = prev === SHARED ? current : ledger.find((a) => a.id === current)?.code
  if (!code) return ''
  if (next === SHARED) return code
  return ledger.find((a) => a.entity_id === next && a.code === code)?.id ?? ''
}
