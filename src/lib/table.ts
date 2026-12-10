// A small, format-neutral table model. Reports build these; CSV, Excel, PDF
// and the screen all render from the same data, so the numbers always match.
import { formatMoney, toDecimal, type Cents } from './money'

export type Column = { header: string; kind?: 'text' | 'money' | 'date'; width?: number }
export type Cell = string | Cents | null
export type Row = { cells: Cell[]; style?: 'heading' | 'total' | 'subtotal' }
export type ReportTable = { title: string; subtitle?: string; columns: Column[]; rows: Row[]; note?: string }

export const text = (cells: Cell[], style?: Row['style']): Row => ({ cells, style })

/** Display text for a cell (screen and PDF). */
export function display(cell: Cell, kind: Column['kind']): string {
  if (cell === null) return ''
  if (typeof cell === 'bigint') return kind === 'money' ? formatMoney(cell) : cell.toString()
  return cell
}

// Spreadsheet apps execute cells that start with these characters.
const risky = /^[=+\-@\t\r]/

function csvCell(cell: Cell, kind: Column['kind']): string {
  let v = cell === null ? '' : typeof cell === 'bigint' ? toDecimal(cell) : cell
  if (typeof cell === 'string' && kind !== 'money' && risky.test(v)) v = `'${v}`
  return /[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v
}

export function toCsv(t: ReportTable): string {
  const lines = [t.columns.map((c) => csvCell(c.header, 'text')).join(',')]
  for (const r of t.rows) lines.push(r.cells.map((c, i) => csvCell(c, t.columns[i]?.kind)).join(','))
  return lines.join('\r\n') + '\r\n'
}

export const fileSafe = (s: string) => s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_').toLowerCase() || 'report'
