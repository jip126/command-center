// Personal vehicle trips expensed at the standard mileage rate.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { as, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let alpha: string

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  alpha = await createEntity(db, owner, 'Alpha Games LLC')
})
afterAll(async () => { await db?.close() })

const legs = (...l: [string, string, number][]) => JSON.stringify(l.map(([from, to, miles_tenths]) => ({ from, to, miles_tenths })))

test('a trip with two legs totalling 42.3 miles in 2026 is expensed at 72.5 cents a mile', async () => {
  await as(db, owner, async (q) => {
    const trip = (await q(`select record_vehicle_trip($1, '2026-12-08', 'Art review', $2::jsonb, 'Dana (contractor)', 'Character sheets') as id`,
      [alpha, legs(['Home', 'Studio', 200], ['Studio', 'Home', 223])])).rows[0].id
    const t = (await q(`select amount_minor::int as a, rate_tenth_cents as r, miles_tenths as m, origin, destination, met_with, discussed, expense_status from vehicle_trip_log where id = $1`, [trip])).rows[0]
    // 42.3 x 72.5 = 30.6675 -> 30.67
    expect(t).toEqual({ a: 3067, r: 725, m: 423, origin: 'Home', destination: 'Home', met_with: 'Dana (contractor)', discussed: 'Character sheets', expense_status: 'posted' })
    const reg = (await q(`select account_code, amount_minor::int as a, paid_by, owner_treatment from expense_register where entity_id = $1`, [alpha])).rows
    expect(reg).toEqual([{ account_code: '7040', a: 3067, paid_by: 'owner_personal', owner_treatment: 'due_to_owner' }])
    // A second trip reuses the same personal vehicle account.
    await q(`select record_vehicle_trip($1, '2026-12-09', 'Bank visit', $2::jsonb)`, [alpha, legs(['Home', 'Bank', 100])])
    expect((await q(`select count(*)::int as n from financial_accounts where notes = 'Personal vehicle (mileage)'`)).rows[0].n).toBe(1)
  })
})

test('a year without a rate is refused with a clear message', async () => {
  await as(db, owner, async (q) => {
    await q('savepoint s')
    await expect(q(`select record_vehicle_trip($1, '2027-01-05', 'Trip', $2::jsonb)`, [alpha, legs(['A', 'B', 100])])).rejects.toThrow(/No mileage rate is set for 2027/)
    await q('rollback to savepoint s')
    await expect(q(`select record_vehicle_trip($1, '2026-01-05', 'Trip', $2::jsonb)`, [alpha, legs(['A', '', 100])])).rejects.toThrow(/Each leg needs/)
  })
})
