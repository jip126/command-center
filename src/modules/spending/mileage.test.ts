import { expect, test } from 'vitest'
import { mileageAmount, parseMiles, rateLabel } from './api'

test('miles parse to tenths and amounts round like the database', () => {
  expect(parseMiles('42.3')).toBe(423)
  expect(parseMiles('42')).toBe(420)
  expect(parseMiles('1,204.5')).toBe(12045)
  expect(parseMiles('abc')).toBeNull()
  expect(parseMiles('0')).toBeNull()
  expect(mileageAmount(423, 725)).toBe(3067n) // 30.6675 -> 30.67
  expect(mileageAmount(846, 725)).toBe(6134n) // 61.335 -> 61.34
  expect(rateLabel(725)).toBe('72.5 cents')
  expect(rateLabel(700)).toBe('70 cents')
})
