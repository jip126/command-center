export const stages = [
  ['development', 'Development'], ['formation', 'Formation'], ['pre_launch', 'Pre-launch'], ['launched', 'Launched'],
  ['revenue_generating', 'Revenue generating'], ['profitable', 'Profitable'], ['closing', 'Closing'], ['closed', 'Closed'],
] as const
export type Stage = (typeof stages)[number][0]
export const stageLabel = (s: string) => stages.find(([k]) => k === s)?.[1] ?? s

export const formationStatuses = [
  ['not_formed', 'Not formed yet'], ['formed', 'Formed'], ['dissolved', 'Dissolved'],
] as const
export type FormationStatus = (typeof formationStatuses)[number][0]
export const formationLabel = (s: string) => formationStatuses.find(([k]) => k === s)?.[1] ?? s

export type LegalEntity = {
  id: string
  legal_name: string
  dba: string | null
  description: string | null
  industry: string | null
  naics_code: string | null
  entity_type_id: string | null
  formation_status: FormationStatus
  stage: Stage
  formation_date: string | null
  formation_jurisdiction: string | null
  fiscal_year_end_month: number
  reporting_basis: 'cash' | 'accrual'
  base_currency: string
  website: string | null
  debt_status: 'unknown' | 'none' | 'has_debt'
  debt_status_confirmed_at: string | null
  updated_at: string
}

export type EntityType = { id: string; code: string; name: string }

export const registrationKinds = [
  ['formation', 'Formation'], ['foreign_qualification', 'Foreign qualification'], ['tax_registration', 'Tax registration'],
  ['license', 'License'], ['permit', 'Permit'], ['annual_report', 'Annual report'], ['other', 'Other'],
] as const
export const registrationStatuses = [
  ['unknown', 'Unknown'], ['not_started', 'Not started'], ['in_progress', 'In progress'], ['active', 'Active'],
  ['expired', 'Expired'], ['withdrawn', 'Withdrawn'], ['not_applicable', 'Not applicable'],
] as const
export const labelOf = (list: readonly (readonly [string, string])[], k: string) => list.find(([v]) => v === k)?.[1] ?? k

export type Registration = {
  id: string
  entity_id: string
  jurisdiction: string
  kind: string
  name: string | null
  registration_number: string | null
  status: string
  registered_on: string | null
  due_date: string | null
  renewal_date: string | null
  fee_minor: number | null
  notes: string | null
}

export type Party = { id: string; kind: 'person' | 'entity'; display_name: string }

export type OwnershipInterest = {
  id: string
  owner_party_id: string
  owned_entity_id: string
  economic_pct: string // numeric comes back as a string: never parsed to float for math
  voting_pct: string | null
  interest_class: string
  effective_from: string
  effective_to: string | null
  notes: string | null
}

export type Identifier = { id: string; entity_id: string; kind: string; jurisdiction: string | null; value: string }

// Businesses are always listed alphabetically, ignoring a leading "The", "A" or "An".
export const nameSortKey = (name: string) => name.trim().replace(/^(the|an|a)\s+/i, '').toLowerCase()
export const byBusinessName = <T extends { legal_name: string }>(a: T, b: T) =>
  nameSortKey(a.legal_name).localeCompare(nameSortKey(b.legal_name), undefined, { numeric: true }) || a.legal_name.localeCompare(b.legal_name)

// Until a business has launched, its dashboards lead with what is left to set it up.
export const isPreLaunch = (e: { stage: string }) => ['development', 'formation', 'pre_launch'].includes(e.stage)

/**
 * Whether a business existed on a date (Patrick 2026-12-12): it exists from its
 * formation date on, and one with no formation date doesn't exist yet. Expenses
 * may only be assigned to businesses that existed on the expense date. The
 * database enforces the same rule.
 */
export function existedOn(e: Pick<LegalEntity, 'formation_date'> & { id?: string }, date: string,
                          all?: (Pick<LegalEntity, 'formation_date'> & { id: string; legal_name: string })[]) {
  if (!!e.formation_date && !!date && e.formation_date <= date) return true
  // Before any business existed, the first business formed takes the cost (Patrick 2026-12-12).
  if (!all || !date || !e.id || all.some((x) => x.formation_date && x.formation_date <= date)) return false
  return firstFormed(all)?.id === e.id
}

/** The first business formed (earliest formation date, then name). */
export function firstFormed<T extends Pick<LegalEntity, 'formation_date'> & { id: string; legal_name: string }>(all: T[]): T | undefined {
  return [...all].filter((x) => x.formation_date)
    .sort((a, b) => a.formation_date!.localeCompare(b.formation_date!) || a.legal_name.localeCompare(b.legal_name) || a.id.localeCompare(b.id))[0]
}

/** Why a business can't take an expense on a date, or null if it can. Pass every business to apply the first-business rule. */
export function notYetFormed(e: Pick<LegalEntity, 'formation_date'> & { id?: string }, date: string,
                             all?: (Pick<LegalEntity, 'formation_date'> & { id: string; legal_name: string })[]): string | null {
  if (existedOn(e, date, all)) return null
  if (!e.formation_date) return 'Not formed yet'
  const [y, m, d] = e.formation_date.split('-').map(Number)
  return `Formed ${new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
}
