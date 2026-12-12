import { describe, expect, test } from 'vitest'
import type { ExpenseLine } from './api'
import { dateBounds, defaultView, filterExpenses, groupExpenses, parseView, shareOf } from './expenseView'

const line = (p: Partial<ExpenseLine>): ExpenseLine => ({
  entity_id: 'a', entry_id: 'e1', entry_date: '2026-05-02', account_id: 'x', account_code: '7400', account_name: 'Rent',
  subtype: 'opex', product_id: null, amount_minor: 1000, memo: null, vendor: 'Landlord', paid_by: 'entity_account',
  owner_treatment: null, expense_detail_id: 'd1', source_transaction_id: 't1', counterparty_entity_id: null,
  receipt_document_id: null, is_voided: false, ...p,
})

describe('expense view', () => {
  const lines = [
    line({ entity_id: 'a', entry_id: 'e1', expense_detail_id: 'd1', amount_minor: 500 }),
    line({ entity_id: 'b', entry_id: 'e2', expense_detail_id: 'd2', amount_minor: 500 }),
    line({ entity_id: 'a', entry_id: 'e3', source_transaction_id: 't2', expense_detail_id: 'd3', vendor: 'Staples', account_code: '6100', account_name: 'Supplies', entry_date: '2025-12-30', amount_minor: 250 }),
    line({ entity_id: 'a', entry_id: 'e4', source_transaction_id: 't3', expense_detail_id: 'd4', vendor: 'Old', is_voided: true }),
    line({ entity_id: 'a', entry_id: 'e5', source_transaction_id: null, expense_detail_id: null, vendor: null, is_voided: true, amount_minor: -1000 }),
  ]
  const all = groupExpenses(lines)

  test('lines from one payment in two businesses form one shared expense', () => {
    const rent = all.find((e) => e.key.startsWith('t1'))!
    expect(rent.shared).toBe(true)
    expect(rent.total).toBe(1000n)
    expect(rent.entityIds).toEqual(['a', 'b'])
    expect(shareOf(rent, 'b')).toBe(500n)
    expect(rent.editId).toBe('d1')
    expect(all.find((e) => e.key.startsWith('t2'))!.shared).toBe(false)
  })

  test('voided entries are hidden unless asked for', () => {
    const v = { ...defaultView, range: 'all' as const }
    expect(filterExpenses(all, v, '2026-12-12')).toHaveLength(2)
    expect(filterExpenses(all, { ...v, showVoided: true }, '2026-12-12')).toHaveLength(4)
  })

  test('scope, business, category, date and search filters', () => {
    const v = { ...defaultView, range: 'all' as const }
    expect(filterExpenses(all, { ...v, scope: 'shared' }, '2026-12-12').map((e) => e.vendor)).toEqual(['Landlord'])
    expect(filterExpenses(all, { ...v, scope: 'single' }, '2026-12-12').map((e) => e.vendor)).toEqual(['Staples'])
    // A shared expense stays while any of its businesses is shown.
    expect(filterExpenses(all, { ...v, hiddenBusinesses: ['a'] }, '2026-12-12').map((e) => e.vendor)).toEqual(['Landlord'])
    expect(filterExpenses(all, { ...v, category: '6100' }, '2026-12-12')).toHaveLength(1)
    expect(filterExpenses(all, { ...defaultView }, '2026-12-12').map((e) => e.vendor)).toEqual(['Landlord'])
    expect(filterExpenses(all, v, '2026-12-12', 'stap')).toHaveLength(1)
  })

  test('date ranges', () => {
    expect(dateBounds({ range: 'last_month', from: '', to: '' }, '2026-01-15')).toEqual(['2025-12-01', '2025-12-31'])
    expect(dateBounds({ range: 'this_month', from: '', to: '' }, '2028-02-03')).toEqual(['2028-02-01', '2028-02-29'])
    expect(dateBounds({ range: 'all', from: '', to: '' }, '2026-01-15')).toEqual(['', ''])
  })

  test('saved settings fill in new options', () => {
    const v = parseView(JSON.stringify({ scope: 'shared', columns: { receipt: false } }))
    expect(v.scope).toBe('shared')
    expect(v.columns).toEqual({ ...defaultView.columns, receipt: false })
    expect(parseView('not json')).toEqual(defaultView)
  })
})
