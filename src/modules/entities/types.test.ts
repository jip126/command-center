import { describe, expect, it } from 'vitest'
import { byBusinessName, nameSortKey, stageLabel } from './types'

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
