// Reads a utility bill's text (electric, internet, phone, rent...) and guesses
// the amount for the month, the month it covers, and its due date. Runs in the
// browser; the guesses are shown for the user to confirm.
import { findDate, parseReceipt } from './receipt'

export type BillGuess = { amount: string | null; month: string | null; billDate: string | null; dueDate: string | null; vendor: string }

const AMOUNT = /\$?\s?(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})(?!\d)/g
const pad = (n: number) => String(n).padStart(2, '0')
const toText = (c: bigint) => `${c / 100n}.${pad(Number(c % 100n))}`

function amountsIn(line: string): bigint[] {
  return [...line.matchAll(AMOUNT)].map((m) => BigInt(m[1].replaceAll(',', '')) * 100n + BigInt(m[2]))
}

/** Every date on a line, in order. */
function datesIn(line: string): string[] {
  const out: string[] = []
  let rest = line
  for (let i = 0; i < 4; i++) {
    const d = findDate(rest)
    if (!d) break
    out.push(d)
    // Drop up to and including the first 4-digit year (or 2-digit year after a slash) and keep looking.
    const cut = /\b20\d{2}\b|\/\d{2}\b(?!\/)/.exec(rest)
    if (!cut) break
    rest = rest.slice(cut.index + cut[0].length)
  }
  return out
}

/** A date on the same line as a label, or on the next line (bills often put the value under the label). */
function dateNear(lines: string[], label: RegExp, pickLast = false): string | null {
  for (let i = 0; i < lines.length; i++) {
    if (!label.test(lines[i])) continue
    const here = datesIn(lines[i])
    if (here.length) return pickLast ? here.at(-1)! : here[0]
    const next = lines[i + 1] ? datesIn(lines[i + 1]) : []
    if (next.length) return pickLast ? next.at(-1)! : next[0]
  }
  return null
}

function amountNear(lines: string[], label: RegExp, skip?: RegExp): bigint | null {
  for (let i = 0; i < lines.length; i++) {
    if (!label.test(lines[i]) || (skip && skip.test(lines[i]))) continue
    const here = amountsIn(lines[i])
    if (here.length) return here.at(-1)!
    const next = lines[i + 1] ? amountsIn(lines[i + 1]) : []
    if (next.length && !(skip && skip.test(lines[i + 1]))) return next[0]
  }
  return null
}

export function parseBill(text: string): BillGuess {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const receipt = parseReceipt(text)
  const PREVIOUS = /previous|last\s+(bill|month|payment)|payment\s+received|thank\s+you\s+for\s+your\s+payment|past\s+due|late\s+fee\s+if/i
  // What this month's bill costs: current/new charges first, then the amount due.
  const amount =
    amountNear(lines, /total\s+(current|new)\s+charges|current\s+(month'?s?\s+)?charges|new\s+charges|current\s+bill|monthly\s+(charge|total|rent)|rent\s+due/i, PREVIOUS)
    ?? amountNear(lines, /total\s+amount\s+due|amount\s+due|total\s+due|balance\s+due|please\s+pay|pay\s+this\s+amount|amount\s+to\s+pay/i, PREVIOUS)
    ?? (receipt.total ? BigInt(receipt.total.replace('.', '')) : null)

  const billDate = dateNear(lines, /statement\s+date|bill(ing)?\s+date|invoice\s+date|date\s+of\s+(bill|statement|invoice)|issue\s+date/i)
  const periodEnd = dateNear(lines, /(billing|service|statement)\s+(period|dates?|from)|period\s+covered|for\s+service\s+(from|through)|service\s+through/i, true)
  const dueDate = dateNear(lines, /due\s+(date|by|on)|payment\s+due|pay\s+by|please\s+pay\s+by|amount\s+due\s+(by|on)/i)
  const any = receipt.date
  // The month a bill is "for": its statement date, else the end of its service period, else its due date.
  const basis = billDate ?? periodEnd ?? dueDate ?? any
  return {
    amount: amount != null && amount > 0n ? toText(amount) : null,
    month: basis ? basis.slice(0, 7) : null,
    billDate: billDate ?? any,
    dueDate,
    vendor: receipt.vendor,
  }
}
