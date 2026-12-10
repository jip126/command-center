import { describe, expect, test } from 'vitest'
import { guessMapping, parseDate, readCsv, toImportRows, type CsvMapping } from './csv'

describe('parseDate', () => {
  test.each([
    ['2026-03-01', 'YYYY-MM-DD', '2026-03-01'],
    ['3/1/2026', 'MM/DD/YYYY', '2026-03-01'],
    ['03/01/26', 'MM/DD/YYYY', '2026-03-01'],
    ['1/3/2026', 'DD/MM/YYYY', '2026-03-01'],
    ['2026-03-01T10:22:00', 'YYYY-MM-DD', '2026-03-01'],
  ] as const)('%s as %s', (text, f, iso) => expect(parseDate(text, f)).toBe(iso))

  test.each([['2026-02-30', 'YYYY-MM-DD'], ['13/01/2026', 'MM/DD/YYYY'], ['hello', 'MM/DD/YYYY']] as const)(
    'rejects %s', (text, f) => expect(() => parseDate(text, f)).toThrow())
})

const bank = `﻿Date,Description,Amount,Transaction ID
03/01/2026,APPLE.COM/BILL,-0.99,A1
03/01/2026,APPLE.COM/BILL,-0.99,A2
03/02/2026,"GITHUB, INC",-25.00,A3
03/05/2026,Owner deposit,"1,500.00",A4
03/06/2026,Pending hold,0.00,A5
`

describe('bank CSV with one signed amount column', () => {
  test('maps, keeps genuine repeated charges, skips zero rows', () => {
    const { headers, records } = readCsv(bank)
    const m = guessMapping(headers)
    expect(m).toMatchObject({ date: 'Date', description: 'Description', amount: 'Amount', externalId: 'Transaction ID' })
    const { rows, errors } = toImportRows(records, m)
    expect(errors).toEqual([])
    expect(rows.map((r) => [r.date, r.amount_minor, r.description])).toEqual([
      ['2026-03-01', '-99', 'APPLE.COM/BILL'],
      ['2026-03-01', '-99', 'APPLE.COM/BILL'],
      ['2026-03-02', '-2500', 'GITHUB, INC'],
      ['2026-03-05', '150000', 'Owner deposit'],
    ])
  })
})

describe('card CSV with separate debit and credit columns', () => {
  test('money out becomes negative, payments in become positive', () => {
    const card = `Posted Date,Payee,Debit,Credit\n2026-04-02,Unity,19.99,\n2026-04-21,PAYMENT THANK YOU,,19.99\n`
    const { records } = readCsv(card)
    const m: CsvMapping = { date: 'Posted Date', description: 'Payee', debit: 'Debit', credit: 'Credit', dateFormat: 'YYYY-MM-DD', invertSign: false }
    expect(toImportRows(records, m).rows.map((r) => r.amount_minor)).toEqual(['-1999', '1999'])
  })

  test('cards that show purchases as positive amounts can be flipped', () => {
    const { records } = readCsv(`Date,Description,Amount\n2026-04-02,Unity,19.99\n`)
    const m: CsvMapping = { date: 'Date', description: 'Description', amount: 'Amount', dateFormat: 'YYYY-MM-DD', invertSign: true }
    expect(toImportRows(records, m).rows[0].amount_minor).toBe('-1999')
  })

  test('bad rows are reported by line number and the rest still import', () => {
    const { records } = readCsv(`Date,Description,Amount\n2026-04-02,Ok,-1.00\nnot a date,Bad,-2.00\n2026-04-03,Bad amount,abc\n`)
    const m: CsvMapping = { date: 'Date', description: 'Description', amount: 'Amount', dateFormat: 'YYYY-MM-DD', invertSign: false }
    const { rows, errors } = toImportRows(records, m)
    expect(rows.length).toBe(1)
    expect(errors.map((e) => e.line)).toEqual([3, 4])
  })
})
