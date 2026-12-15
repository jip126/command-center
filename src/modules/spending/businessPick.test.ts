import { describe, expect, it } from 'vitest'
import { carryCategory, pickProblem } from './businessPick'

const name = (id: string) => id.toUpperCase()
const ok = () => null

describe('picking the business for an expense', () => {
  it('needs one business that existed on the date', () => {
    const early = (id: string) => (id === 'b' ? 'Formed Aug 1, 2026' : null)
    expect(pickProblem('', ok, name)).toBe('Pick a business.')
    expect(pickProblem('b', early, name)).toMatch(/B can't take an expense on this date \(formed aug 1, 2026\)/)
    expect(pickProblem('a', early, name)).toBe('')
  })
  it('keeps the category when switching businesses', () => {
    const ledger = [{ id: 'a1', entity_id: 'a', code: '7220' }, { id: 'b1', entity_id: 'b', code: '7220' }]
    expect(carryCategory('b', 'a1', ledger)).toBe('b1')
    expect(carryCategory('', 'a1', ledger)).toBe('')
    expect(carryCategory('c', 'a1', ledger)).toBe('')
  })
})
