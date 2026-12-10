import { describe, expect, test } from 'vitest'
import { findDate, parseReceipt } from './receipt'

describe('receipt parsing', () => {
  test('a typical store receipt', () => {
    const g = parseReceipt(`OFFICE DEPOT #1234
2200 N Main St
Tel (555) 123-4567
12/08/2026 14:32
PAPER A4        12.99
INK BLACK       34.50
SUBTOTAL        47.49
SALES TAX 7%     3.32
TOTAL           50.81
VISA ****1111   50.81
THANK YOU`)
    expect(g).toEqual({ vendor: 'Office Depot 1234', date: '2026-12-08', total: '50.81', tax: '3.32',
      items: [{ description: 'Paper A4', amount: '12.99' }, { description: 'Ink Black', amount: '34.50' }] })
  })

  test('an online invoice with amount due and thousands', () => {
    const g = parseReceipt(`Receipt from GitHub, Inc.
Invoice #ABC-123
Date paid: Nov 3, 2026
GitHub Team x 4   1,200.00
Total             1,200.00
Amount paid      $1,200.00`)
    expect(g.vendor).toBe('GitHub, Inc.')
    expect(g.date).toBe('2026-11-03')
    expect(g.total).toBe('1200.00')
  })

  test('falls back to the largest amount', () => {
    expect(parseReceipt('Joe Coffee\n2 lattes 9.50\nTip 2.00\n11.50').total).toBe('11.50')
  })

  test('dates in several formats', () => {
    expect(findDate('2026-01-31')).toBe('2026-01-31')
    expect(findDate('31/01/2026')).toBe('2026-01-31')
    expect(findDate('on 7 Feb 2026')).toBe('2026-02-07')
    expect(findDate('02/30/2026')).toBeNull()
  })
})
