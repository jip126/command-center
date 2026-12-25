import { describe, expect, it } from 'vitest'
import { billBelongsElsewhere } from './sharedBills'

const water = { id: 'w', vendor: null, status: 'active' }
const heat = { id: 'h', vendor: 'Columbia Gas', status: 'active' }

describe('a bill uploaded under the wrong CODB item', () => {
  it('points a Columbia Gas bill to Heating', () => {
    expect(billBelongsElsewhere('COLUMBIA GAS of Ohio\nAmount due $84.10', water, [water, heat])).toBe(heat)
    expect(billBelongsElsewhere('City water and sewer\nAmount due $40', water, [water, heat])).toBeNull()
    expect(billBelongsElsewhere('Columbia Gas', heat, [water, heat])).toBeNull()
    expect(billBelongsElsewhere('Columbia Gas', water, [water, { ...heat, status: 'ended' }])).toBeNull()
  })
})

import { billExpectedIn } from './sharedBills'

describe('when a bill is expected', () => {
  it('monthly every month; quarterly every third month in step with the next due date', () => {
    expect(billExpectedIn({ billing_frequency: 'monthly', next_due_date: null }, '2026-11-01')).toBe(true)
    const water = { billing_frequency: 'quarterly', next_due_date: '2027-01-13' }
    expect(['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01'].map((m) => billExpectedIn(water, m))).toEqual([true, false, false, true, false])
    expect(billExpectedIn({ billing_frequency: 'quarterly', next_due_date: null }, '2026-10-01', '2026-04-01')).toBe(true)
    expect(billExpectedIn({ billing_frequency: 'quarterly', next_due_date: null }, '2026-10-01')).toBe(false)
    expect(billExpectedIn({ billing_frequency: 'annual', next_due_date: '2027-01-01' }, '2026-10-01')).toBe(false)
  })
})

import { isMissing, monthAfter } from './sharedBills'

describe('when a bill begins', () => {
  it('never flags months before it, and flags finished months from it on', () => {
    const bill = { id: 'b', status: 'active' as const, billing_frequency: 'monthly', next_due_date: null, tracked_since: '2026-10-01' }
    const months = ['2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01']
    expect(months.filter((m) => isMissing(bill, m, '2026-12-01', []))).toEqual(['2026-10-01', '2026-11-01'])
    expect(months.filter((m) => isMissing({ ...bill, tracked_since: '2027-02-01' }, m, '2026-12-01', []))).toEqual([])
  })
  it('steps to the next month across a year end', () => {
    expect([monthAfter('2026-09-01'), monthAfter('2026-12-01')]).toEqual(['2026-10-01', '2027-01-01'])
  })
})
