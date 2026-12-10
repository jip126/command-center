// Money is always an integer number of minor units (cents) held in a bigint.
// Nothing here uses floating-point arithmetic.

export type Cents = bigint

const AMOUNT = /^(-)?\$?\s*(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d{0,2}))?$/

/**
 * Parses user or CSV text such as "1,234.56", "$99", "-12.5" or "(45.00)"
 * into cents. Throws on anything ambiguous, including more than two decimals.
 */
export function parseMoney(input: string): Cents {
  let text = input.trim()
  let negative = false
  if (/^\(.*\)$/.test(text)) {
    negative = true
    text = text.slice(1, -1).trim()
  }
  const m = AMOUNT.exec(text)
  if (!m || (m[2] === undefined && (m[3] === undefined || m[3] === ''))) {
    throw new Error(`Not a valid amount: "${input}"`)
  }
  if (m[1]) negative = !negative
  const whole = BigInt((m[2] ?? '0').replaceAll(',', ''))
  const fraction = BigInt((m[3] ?? '').padEnd(2, '0') || '0')
  const cents = whole * 100n + fraction
  return negative ? -cents : cents
}

/** Formats cents for display, e.g. 123456n -> "$1,234.56". */
export function formatMoney(cents: Cents, currency = 'USD', locale = 'en-US'): string {
  const negative = cents < 0n
  const abs = negative ? -cents : cents
  const whole = abs / 100n
  const fraction = (abs % 100n).toString().padStart(2, '0')
  // Intl formats the whole part only, from a bigint, so no float conversion happens.
  const parts = new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 0 })
    .formatToParts(whole)
  const body = parts.map((p) => (p.type === 'integer' || p.type === 'group' || p.type === 'currency' ? p.value : '')).join('')
  return `${negative ? '-' : ''}${body}.${fraction}`
}

/**
 * Splits a total across weights with the largest-remainder method, so the
 * parts always add up to exactly the total. Weights are non-negative integers
 * (for percentages, pass basis points: 33.33% -> 3333n).
 * Ties go to the earlier part, so results are deterministic.
 */
export function allocate(total: Cents, weights: bigint[]): Cents[] {
  if (weights.length === 0) throw new Error('At least one weight is required')
  if (weights.some((w) => w < 0n)) throw new Error('Weights cannot be negative')
  const sum = weights.reduce((a, b) => a + b, 0n)
  if (sum === 0n) throw new Error('Weights must not all be zero')

  const negative = total < 0n
  const abs = negative ? -total : total
  const base = weights.map((w) => (abs * w) / sum)
  const remainders = weights.map((w, i) => ({ i, r: (abs * w) % sum }))
  let left = abs - base.reduce((a, b) => a + b, 0n)
  remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1))
  for (const { i } of remainders) {
    if (left === 0n) break
    base[i] += 1n
    left -= 1n
  }
  return negative ? base.map((c) => -c) : base
}

/** Splits a total equally. */
export const allocateEqually = (total: Cents, parts: number): Cents[] =>
  allocate(total, Array.from({ length: parts }, () => 1n))

export const sum = (values: Cents[]): Cents => values.reduce((a, b) => a + b, 0n)

/** Plain decimal text for exports, e.g. -123456n -> "-1234.56". */
export function toDecimal(cents: Cents): string {
  const negative = cents < 0n
  const abs = negative ? -cents : cents
  return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`
}
