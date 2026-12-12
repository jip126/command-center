import { describe, expect, it } from 'vitest'
import { byBusinessName, existedOn, nameSortKey, notYetFormed, stageLabel } from './types'

describe('business names', () => {
  it('sorts alphabetically ignoring a leading article', () => {
    const names = ['The Zebra Co', 'Apple LLC', 'A Better Way', 'an Orchard', 'Theory Labs', 'Mango']
    expect(names.map((legal_name) => ({ legal_name })).sort(byBusinessName).map((e) => e.legal_name))
      .toEqual(['Apple LLC', 'A Better Way', 'Mango', 'an Orchard', 'Theory Labs', 'The Zebra Co'])
    expect(nameSortKey('  The   Thing ')).toBe('thing')
  })
  it('labels the stages', () => {
    expect(stageLabel('pre_launch')).toBe('Pre-launch')
    expect(stageLabel('revenue_generating')).toBe('Revenue generating')
  })
})

describe('formation dates', () => {
  it('a business exists from its formation date on', () => {
    expect(existedOn({ formation_date: '2026-08-01' }, '2026-07-31')).toBe(false)
    expect(existedOn({ formation_date: '2026-08-01' }, '2026-08-01')).toBe(true)
    expect(existedOn({ formation_date: null }, '2026-08-01')).toBe(false)
    expect(notYetFormed({ formation_date: '2026-08-01' }, '2026-07-01')).toBe('Formed Aug 1, 2026')
    expect(notYetFormed({ formation_date: null }, '2026-07-01')).toBe('Not formed yet')
    expect(notYetFormed({ formation_date: '2026-08-01' }, '2026-09-01')).toBeNull()
  })
  it('before any business existed, the first business formed takes the cost', () => {
    const all = [{ id: 'a', legal_name: 'Alpha', formation_date: '2026-03-01' }, { id: 'b', legal_name: 'Beta', formation_date: '2026-08-01' },
                 { id: 'c', legal_name: 'Idea', formation_date: null }]
    expect(existedOn(all[0], '2026-01-10', all)).toBe(true)
    expect(existedOn(all[1], '2026-01-10', all)).toBe(false)
    expect(existedOn(all[2], '2026-01-10', all)).toBe(false)
    // Once Alpha exists, Beta still has to wait for its own date.
    expect(existedOn(all[1], '2026-05-01', all)).toBe(false)
  })
})
