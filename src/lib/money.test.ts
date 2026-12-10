import { describe, expect, test } from 'vitest'
import { allocate, allocateEqually, formatMoney, parseMoney, sum } from './money'

describe('parseMoney', () => {
  test.each([
    ['0', 0n], ['12', 1200n], ['12.5', 1250n], ['12.05', 1205n], ['.99', 99n], ['$1,234.56', 123456n],
    ['-12.34', -1234n], ['(45.00)', -4500n], ['  7.10 ', 710n], ['1000000.01', 100000001n],
  ])('%s -> %s cents', (text, cents) => expect(parseMoney(text)).toBe(cents))

  test.each(['', 'abc', '1.234', '1,23.00', '12.3.4', '--5', '$', '.'])('rejects %j', (text) =>
    expect(() => parseMoney(text)).toThrow())

  test('0.1 + 0.2 is exactly 0.30', () => expect(parseMoney('0.1') + parseMoney('0.2')).toBe(parseMoney('0.30')))
})

describe('formatMoney', () => {
  test.each([[123456n, '$1,234.56'], [5n, '$0.05'], [-1999n, '-$19.99'], [100000000000n, '$1,000,000,000.00']])(
    '%s -> %s', (cents, text) => expect(formatMoney(cents)).toBe(text))
})

describe('allocate (scenario 7: shared expenses allocate exactly)', () => {
  test('$100.00 three ways is 33.34 + 33.33 + 33.33', () => {
    expect(allocateEqually(10000n, 3)).toEqual([3334n, 3333n, 3333n])
  })

  test('percentages in basis points', () => {
    const parts = allocate(9999n, [5000n, 3000n, 2000n])
    expect(parts).toEqual([4999n, 3000n, 2000n]) // largest remainders (.8, .7) get the extra cents
    expect(sum(parts)).toBe(9999n)
  })

  test('negative totals (refunds) split exactly too', () => {
    const parts = allocateEqually(-100n, 3)
    expect(sum(parts)).toBe(-100n)
  })

  test('parts always sum to the total across many random cases', () => {
    let seed = 42
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
    for (let k = 0; k < 2000; k++) {
      const total = BigInt(rand(10_000_000)) - 5_000_000n
      const weights: bigint[] = Array.from({ length: 1 + rand(7) }, () => BigInt(rand(10000)))
      if (sum(weights) === 0n) weights[0] = 1n
      expect(sum(allocate(total, weights))).toBe(total)
    }
  })

  test('rejects invalid weights', () => {
    expect(() => allocate(100n, [])).toThrow()
    expect(() => allocate(100n, [0n, 0n])).toThrow()
    expect(() => allocate(100n, [-1n, 2n])).toThrow()
  })
})
