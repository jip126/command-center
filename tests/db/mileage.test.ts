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

const leg = (from: string, to: string, miles_tenths: number) => ({ from, to, miles_tenths })

test('a three-day trip expenses each travel day at its year rate; removing it voids every day', async () => {
  await as(db, owner, async (q) => {
    const days = [
      { date: '2026-12-30', legs: [leg('Home', 'Airport', 200), leg('Airport', 'Hotel', 223)] },
      { date: '2027-01-01', legs: [leg('Hotel', 'Home', 400)] },
    ]
    await q(`insert into mileage_rates (year, rate_tenth_cents) values (2027, 750)`)
    const trip = (await q(`select record_trip($1, '2026-12-30', '2027-01-01', 'Studio visit', $2::jsonb, 'Dana', 'Art direction') as id`, [alpha, JSON.stringify(days)])).rows[0].id
    const t = (await q(`select miles_tenths as m, amount_minor::int as a, status, met_with from trip_log where id = $1`, [trip])).rows[0]
    // 42.3 mi x 72.5 = 30.67; 40.0 mi x 75.0 = 30.00
    expect(t).toEqual({ m: 823, a: 6067, status: 'posted', met_with: 'Dana' })
    expect((await q(`select coalesce(sum(amount_minor), 0)::int as s from expense_register where entity_id = $1 and account_code = '7040'`, [alpha])).rows[0].s).toBe(6067)
    await q(`select void_trip($1)`, [trip])
    expect((await q(`select coalesce(sum(amount_minor), 0)::int as s from expense_register where entity_id = $1 and account_code = '7040'`, [alpha])).rows[0].s).toBe(0)
    expect((await q(`select status from trips where id = $1`, [trip])).rows[0].status).toBe('voided')
    expect((await q(`select count(*)::int as n from source_transactions where review_status = 'unreviewed' and source = 'manual'`)).rows[0].n).toBe(0)
  })
})

test('travel days must fall inside the trip and every year needs a rate', async () => {
  await as(db, owner, async (q) => {
    await q('savepoint s')
    await expect(q(`select record_trip($1, '2026-12-01', '2026-12-02', 'Trip', $2::jsonb)`,
      [alpha, JSON.stringify([{ date: '2026-12-05', legs: [leg('A', 'B', 10)] }])])).rejects.toThrow(/within the trip dates/)
    await q('rollback to savepoint s')
    await expect(q(`select record_trip($1, '2028-01-01', '2028-01-01', 'Trip', $2::jsonb)`,
      [alpha, JSON.stringify([{ date: '2028-01-01', legs: [leg('A', 'B', 10)] }])])).rejects.toThrow(/No mileage rate is set for 2028/)
  })
})
