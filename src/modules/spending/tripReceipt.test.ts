import { expect, test } from 'vitest'
import { guessKind, readTripReceipt } from './tripReceipt'

test('a hotel folio fills lodging with check-in and check-out', () => {
  const r = readTripReceipt(`HAMPTON INN & SUITES
Summerville SC
Guest Folio
Arrival Date: 12/05/2026
Departure Date: 12/07/2026
Room Number 214
Room Charge 2 nights 238.00
Tax 31.00
Balance Due 269.00`)
  expect(r.kind).toBe('lodging')
  expect(r.details).toEqual({ check_in: '2026-12-05', check_out: '2026-12-07' })
  expect(r.amount).toBe('269.00')
  expect(r.date).toBe('2026-12-07')
  expect(r.vendor).toMatch(/Hampton Inn/)
})

test('gas, meals, rental cars and flights are told apart', () => {
  expect(guessKind('SHELL\nPump # 4\nUnleaded 10.2 gal\nTotal 32.10')).toEqual({ kind: 'ground', ground: 'fuel' })
  expect(guessKind("Waffle House #1234\nServer: Jo\nTable 6\nTotal 18.40")).toEqual({ kind: 'meal' })
  expect(guessKind('Enterprise Rent-A-Car\nRental Agreement 1234\nTotal 210.00')).toEqual({ kind: 'ground', ground: 'rental' })
  expect(guessKind('Lowes Home Centers\n2x4 stud 3.98\nTotal 41.20')).toEqual({ kind: 'other' })
})

test('an airline itinerary fills the route, dates and confirmation', () => {
  const r = readTripReceipt(`Delta Air Lines
Confirmation #: G7XK2P
Depart: Dec 5, 2026  DTW - CHS
Return: Dec 8, 2026  CHS - DTW
Total 412.60`)
  expect(r.kind).toBe('flight')
  expect(r.details).toMatchObject({ from: 'DTW', to: 'CHS', confirmation: 'G7XK2P', departs: '2026-12-05', returns: '2026-12-08' })
  expect(r.amount).toBe('412.60')
})

test('a known kind is kept even if the text looks like something else', () => {
  expect(readTripReceipt('Shell\nTotal 30.00', 'meal').kind).toBe('meal')
})
