import { describe, expect, test } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import { toCsv } from '../../lib/table'
import { toXlsx } from '../../lib/xlsx'
import { balanceSheet, profitAndLoss, trialBalance, type Activity } from './build'

const a = (code: string, account_type: Activity['account_type'], subtype: string, opening: bigint, debit: bigint, credit: bigint): Activity =>
  ({ account_id: code, code, name: `Acct ${code}`, account_type, subtype, opening, debit, credit, closing: opening + debit - credit })

// Owner put in $1,000, spent $250.10 on software, earned $99.99, $20 still on the card.
const rows = [
  a('1010', 'asset', 'bank', 0n, 100000n + 9999n, 23010n),
  a('2010', 'liability', 'credit_card', 0n, 0n, 2000n),
  a('3000', 'equity', 'owner_contribution', 0n, 0n, 100000n),
  a('4000', 'income', 'revenue', 0n, 0n, 9999n),
  a('6100', 'expense', 'software', 0n, 25010n, 0n),
]
const p = { from: '2026-01-01', to: '2026-12-31' }

describe('reports', () => {
  test('profit and loss nets income and expenses exactly', () => {
    const r = profitAndLoss('Alpha', p, rows)
    expect(r.totalIncome).toBe(9999n)
    expect(r.totalExpense).toBe(25010n)
    expect(r.net).toBe(-15011n)
    expect(r.table.rows.at(-1)!.cells[0]).toBe('Net loss')
  })

  test('balance sheet balances, including unclosed earnings', () => {
    const r = balanceSheet('Alpha', '2026-12-31', rows)
    expect(r.balanced).toBe(true)
    expect(r.totalAssets).toBe(86989n)
    expect(r.table.note).toBeUndefined()
  })

  test('trial balance debits equal credits', () => {
    const t = trialBalance('Alpha', '2026-12-31', rows)
    const total = t.rows.at(-1)!.cells
    expect(total[2]).toBe(total[3])
  })

  test('csv uses plain decimals and neutralizes formulas in text', () => {
    const csv = toCsv({ title: 't', columns: [{ header: 'Vendor' }, { header: 'Amount', kind: 'money' }],
      rows: [{ cells: ['=HYPERLINK("x")', -1234n] }, { cells: ['Acme, Inc.', 5n] }] })
    expect(csv).toBe('Vendor,Amount\r\n"\'=HYPERLINK(""x"")",-12.34\r\n"Acme, Inc.",0.05\r\n')
  })

  test('xlsx is a valid package with numeric money cells', () => {
    const bytes = toXlsx([{ sheet: 'Profit and loss', table: profitAndLoss('Alpha & Co <LLC>', p, rows).table }])
    const files = unzipSync(bytes)
    expect(Object.keys(files)).toContain('xl/worksheets/sheet1.xml')
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml'])
    expect(sheet).toContain('<v>99.99</v>')
    expect(sheet).toContain('<v>-150.11</v>')
    expect(sheet).toContain('Alpha &amp; Co &lt;LLC&gt;')
    expect(strFromU8(files['xl/workbook.xml'])).toContain('name="Profit and loss"')
  })
})

describe('periods', async () => {
  const { range } = await import('./period')
  test('presets', () => {
    expect(range('last_month', '2026-01-15')).toEqual({ from: '2025-12-01', to: '2025-12-31' })
    expect(range('last_quarter', '2026-02-10')).toEqual({ from: '2025-10-01', to: '2025-12-31' })
    expect(range('this_month', '2028-02-03')).toEqual({ from: '2028-02-01', to: '2028-02-29' })
    expect(range('last_year', '2026-12-10')).toEqual({ from: '2025-01-01', to: '2025-12-31' })
  })
})

describe('pdf', () => {
  test('renders a statement PDF', async () => {
    const { toPdf } = await import('../../lib/pdf')
    const bytes = await toPdf([profitAndLoss('Alpha', p, rows).table, trialBalance('Alpha', '2026-12-31', rows)], 'Alpha · test')
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-')
    expect(bytes.length).toBeGreaterThan(1500)
  }, 20000)
})
