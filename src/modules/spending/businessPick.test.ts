import { describe, expect, it } from 'vitest'
import { carryCategory, customFromEqual, entityValue, pickProblem, pickShares, SHARED } from './businessPick'

const name = (id: string) => id.toUpperCase()
const ok = () => null

describe('picking businesses for an expense', () => {
  it('one business, several, or none', () => {
    expect(entityValue({ ids: [], custom: null })).toBe('')
    expect(entityValue({ ids: ['a'], custom: null })).toBe('a')
    expect(entityValue({ ids: ['a', 'b'], custom: null })).toBe(SHARED)
  })
  it('splits equally to the cent unless amounts are typed', () => {
    expect(pickShares({ ids: ['a', 'b', 'c'], custom: null }, 1000n).map((s) => s.cents)).toEqual([334n, 333n, 333n])
    expect(customFromEqual({ ids: ['a', 'b'], custom: null }, 1001n)).toEqual({ a: '5.01', b: '5.00' })
    expect(pickShares({ ids: ['a', 'b'], custom: { a: '7', b: 'x' } }, 1000n).map((s) => s.cents)).toEqual([700n, -1n])
  })
  it('flags a business that did not exist on the date, and shares that do not add up', () => {
    const early = (id: string) => (id === 'b' ? 'Formed Aug 1, 2026' : null)
    expect(pickProblem({ ids: ['a', 'b'], custom: null }, 1000n, early, name)).toMatch(/B can't take an expense on this date \(formed aug 1, 2026\)/)
    expect(pickProblem({ ids: [], custom: null }, 1000n, ok, name)).toBe('Pick at least one business.')
    expect(pickProblem({ ids: ['a', 'b'], custom: { a: '3', b: '3' } }, 1000n, ok, name)).toBe('The shares add up to $6.00, not $10.00.')
    expect(pickProblem({ ids: ['a', 'b'], custom: { a: '5', b: '5' } }, 1000n, ok, name)).toBe('')
  })
  it('keeps the category when switching between one business and several', () => {
    const ledger = [{ id: 'a1', entity_id: 'a', code: '7220' }, { id: 'b1', entity_id: 'b', code: '7220' }]
    expect(carryCategory('a', SHARED, 'a1', ledger)).toBe('7220')
    expect(carryCategory(SHARED, 'b', '7220', ledger)).toBe('b1')
    expect(carryCategory('a', 'b', 'a1', ledger)).toBe('b1')
    expect(carryCategory('a', '', 'a1', ledger)).toBe('')
  })
})
