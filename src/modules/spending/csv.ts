// Turns a bank or card CSV export into rows for import_transactions().
// Pure functions: no network, no floating point.
import Papa from 'papaparse'
import { parseMoney } from '../../lib/money'

export type DateFormat = 'YYYY-MM-DD' | 'MM/DD/YYYY' | 'DD/MM/YYYY'

export type CsvMapping = {
  date: string
  description: string
  payee?: string
  externalId?: string
  /** Either one signed amount column... */
  amount?: string
  /** ...or separate money-out and money-in columns. */
  debit?: string
  credit?: string
  dateFormat: DateFormat
  /** Some card exports show purchases as positive numbers; flip them so money out is negative. */
  invertSign: boolean
}

export type ImportRow = { date: string; amount_minor: string; description: string; payee?: string; external_id?: string }
export type RowError = { line: number; message: string }

export function readCsv(text: string): { headers: string[]; records: Record<string, string>[] } {
  const result = Papa.parse<Record<string, string>>(text.replace(/^﻿/, ''), {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: (h) => h.trim(),
  })
  return { headers: result.meta.fields ?? [], records: result.data }
}

export function parseDate(text: string, format: DateFormat): string {
  const t = text.trim().split(/[ T]/)[0]
  let y: string, m: string, d: string
  if (format === 'YYYY-MM-DD') {
    const r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t)
    if (!r) throw new Error(`Date "${text}" is not YYYY-MM-DD`)
    ;[, y, m, d] = r
  } else {
    const r = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(t)
    if (!r) throw new Error(`Date "${text}" is not ${format}`)
    ;[m, d] = format === 'MM/DD/YYYY' ? [r[1], r[2]] : [r[2], r[1]]
    y = r[3].length === 2 ? `20${r[3]}` : r[3]
  }
  const iso = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`
  const check = new Date(`${iso}T00:00:00Z`)
  if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== iso) {
    throw new Error(`Date "${text}" does not exist`)
  }
  return iso
}

/** Guesses a mapping from common header names. */
export function guessMapping(headers: string[]): CsvMapping {
  const find = (...names: RegExp[]) => headers.find((h) => names.some((n) => n.test(h)))
  return {
    date: find(/^(transaction |posted |post )?date$/i, /date/i) ?? '',
    description: find(/^description$/i, /memo|details|narrative|description/i) ?? '',
    payee: find(/payee|merchant|name/i),
    externalId: find(/^(transaction )?id$/i, /reference|ref\b/i),
    amount: find(/^amount$/i, /amount/i),
    debit: find(/^debit$/i, /withdrawal|money out/i),
    credit: find(/^credit$/i, /deposit|money in/i),
    dateFormat: 'MM/DD/YYYY',
    invertSign: false,
  }
}

export function toImportRows(records: Record<string, string>[], m: CsvMapping): { rows: ImportRow[]; errors: RowError[] } {
  const rows: ImportRow[] = []
  const errors: RowError[] = []
  records.forEach((rec, i) => {
    const line = i + 2 // header is line 1
    try {
      const date = parseDate(rec[m.date] ?? '', m.dateFormat)
      let cents: bigint
      if (m.amount) {
        cents = parseMoney(rec[m.amount] ?? '')
      } else if (m.debit || m.credit) {
        const out = m.debit && (rec[m.debit] ?? '').trim() ? parseMoney(rec[m.debit]) : 0n
        const inn = m.credit && (rec[m.credit] ?? '').trim() ? parseMoney(rec[m.credit]) : 0n
        cents = (inn < 0n ? -inn : inn) - (out < 0n ? -out : out)
      } else {
        throw new Error('No amount column chosen')
      }
      if (m.invertSign) cents = -cents
      if (cents === 0n) return // zero-value rows (holds, notices) are skipped
      const description = (rec[m.description] ?? '').trim()
      rows.push({
        date,
        amount_minor: cents.toString(),
        description,
        ...(m.payee && rec[m.payee]?.trim() ? { payee: rec[m.payee].trim() } : {}),
        ...(m.externalId && rec[m.externalId]?.trim() ? { external_id: rec[m.externalId].trim() } : {}),
      })
    } catch (e) {
      errors.push({ line, message: (e as Error).message })
    }
  })
  return { rows, errors }
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
