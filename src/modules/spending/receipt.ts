// Reads a receipt's text and guesses the vendor, date and total. Everything
// runs in the browser; the guesses are shown for the user to confirm.

export type ReceiptItem = { description: string; amount: string }
export type ReceiptGuess = { vendor: string; date: string | null; total: string | null; tax: string | null; items: ReceiptItem[] }

const AMOUNT = /(?:^|[^\d.,])(\d{1,3}(?:,\d{3})+|\d+)[.,](\d{2})(?![\d])/g
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** Amounts on a line as cents strings, left to right. */
function amounts(line: string): bigint[] {
  const out: bigint[] = []
  for (const m of line.matchAll(AMOUNT)) out.push(BigInt(m[1].replaceAll(',', '')) * 100n + BigInt(m[2]))
  return out
}

const pad = (n: number) => String(n).padStart(2, '0')
function validDate(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null
}

export function findDate(text: string): string | null {
  let m = /\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(text)
  if (m) { const d = validDate(+m[1], +m[2], +m[3]); if (d) return d }
  // US style first: 12/10/2026 or 12-10-26
  for (const x of text.matchAll(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/g)) {
    const d = validDate(+x[3], +x[1], +x[2]) ?? validDate(+x[3], +x[2], +x[1])
    if (d) return d
  }
  m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/i.exec(text)
  if (m) { const d = validDate(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]); if (d) return d }
  m = /\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(\d{4})\b/i.exec(text)
  if (m) { const d = validDate(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]); if (d) return d }
  return null
}

const NOT_VENDOR = /receipt|invoice|welcome|thank|store\s*#|tel\b|phone|www\.|http|@|order|date|time|cashier|^\s*\d|transaction/i

function tidy(name: string) {
  const clean = name.replace(/[^\p{L}\p{N}&'.,\- ]+/gu, ' ').replace(/\s+/g, ' ').trim()
  return clean === clean.toUpperCase() ? clean.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : clean
}

const toText = (c: bigint) => `${c / 100n}.${pad(Number(c % 100n))}`

export function parseReceipt(text: string): ReceiptGuess {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  // "Receipt from Acme" / "Invoice from Acme" name the vendor directly.
  const from = lines.slice(0, 8).map((l) => /\b(?:receipt|invoice|order)\s+from\s+(.+)$/i.exec(l)?.[1]).find(Boolean)
  const vendorLine = from ?? lines.slice(0, 6).find((l) => (l.match(/\p{L}/gu)?.length ?? 0) >= 3 && !NOT_VENDOR.test(l) && amounts(l).length === 0)

  const totalLines = lines.filter((l) => /\b(grand\s*total|total|amount\s*(due|paid)|balance\s*due|total\s*due)\b/i.test(l)
    && !/sub\s*-?\s*total|total\s*(tax|savings|saved|discount|items?|qty)|tax\s*total/i.test(l))
  const strong = totalLines.filter((l) => /grand\s*total|amount\s*(due|paid)|balance\s*due|total\s*due/i.test(l))
  const pick = (ls: string[]) => ls.map((l) => amounts(l).at(-1)).filter((x): x is bigint => x != null)
  let total: bigint | undefined = pick(strong).at(-1)
  if (total == null) total = pick(totalLines).reduce<bigint | undefined>((a, b) => (a == null || b > a ? b : a), undefined)
  if (total == null) total = lines.flatMap(amounts).reduce<bigint | undefined>((a, b) => (a == null || b > a ? b : a), undefined)

  const taxLine = lines.find((l) => /\b(sales\s*)?tax\b/i.test(l) && !/total|before|pre-?tax/i.test(l))
  const tax = taxLine ? amounts(taxLine).at(-1) : undefined

  // Item lines: one amount, some words, and not a total, tax, payment or change line.
  const SKIP = /total|tax|tip|gratuity|change|cash|visa|mastercard|amex|discover|debit|credit|card|balance|amount|paid|payment|savings|discount|tender|auth/i
  const items = lines.flatMap((l) => {
    const a = amounts(l)
    if (a.length === 0 || SKIP.test(l)) return []
    const description = l.replace(AMOUNT, ' ').replace(/[$@x×]\s*$/i, '').replace(/\s+/g, ' ').trim()
    if ((description.match(/\p{L}/gu)?.length ?? 0) < 2 || a.at(-1)! <= 0n) return []
    return [{ description: tidy(description).slice(0, 80), amount: toText(a.at(-1)!) }]
  }).slice(0, 30)

  return {
    items,
    vendor: vendorLine ? tidy(vendorLine).slice(0, 80) : '',
    date: findDate(text),
    total: total != null && total > 0n ? toText(total) : null,
    tax: tax != null ? toText(tax) : null,
  }
}
