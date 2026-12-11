import { describe, expect, test } from 'vitest'
import { parseBill } from './bill'

describe('utility bill parsing', () => {
  test('an electric bill: current charges, statement month, due date', () => {
    const g = parseBill(`FLORIDA POWER COMPANY
Account Number 1234567890
Statement Date: 10/28/2026
Service Period: Sep 27, 2026 - Oct 26, 2026
Previous Balance 142.17
Payment Received - Thank You -142.17
Total Current Charges 156.43
Total Amount Due $156.43
Payment Due Date: 11/18/2026`)
    expect(g).toEqual({ amount: '156.43', month: '2026-10', billDate: '2026-10-28', dueDate: '2026-11-18', vendor: 'Florida Power Company' })
  })

  test('an internet bill with values under their labels and a past-due balance', () => {
    const g = parseBill(`Fiber Co
Bill date
March 3, 2026
Past due balance 20.00
New charges
89.99
Amount due
109.99
Due by
March 24, 2026`)
    expect(g.amount).toBe('89.99')
    expect(g.month).toBe('2026-03')
    expect(g.dueDate).toBe('2026-03-24')
  })

  test('falls back to the amount due and the service period end', () => {
    const g = parseBill(`City Water and Sanitation
Service from 04/01/2026 to 04/30/2026
Water 32.10
Trash 24.00
Amount Due 56.10`)
    expect(g.amount).toBe('56.10')
    expect(g.month).toBe('2026-04')
  })
})
