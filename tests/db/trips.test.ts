// Full business trips: places, drive days, flights, lodging, meals and other costs.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { as, asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let stranger: string
let alpha: string
let card: string
let personal: string

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  stranger = await createUser(db)
  alpha = await createEntity(db, owner, 'Alpha Games LLC')
  card = await asCommit(db, owner, async (q) =>
    (await q(`insert into financial_accounts (entity_id, ownership, nickname, account_type) values ($1, 'business', 'Card', 'credit_card') returning id`, [alpha])).rows[0].id)
  personal = await asCommit(db, owner, async (q) =>
    (await q(`insert into financial_accounts (entity_id, ownership, nickname, account_type) values (null, 'personal', 'Personal card', 'credit_card') returning id`)).rows[0].id)
})
afterAll(async () => { await db?.close() })

const info = (extra: Record<string, unknown> = {}) => ({
  name: 'GDC 2027', purpose: 'Pitch meetings', start: '2026-12-14', end: '2026-12-17', mode: 'fly',
  locations: [{ city: 'San Francisco', region: 'CA', country: 'USA' }], met_with: 'Publisher', ...extra,
})

test('a flying trip posts each cost to its own category and shows in the trip log', async () => {
  await as(db, owner, async (q) => {
    const items = [
      { kind: 'flight', date: '2026-12-01', amount_minor: 45000, account: card, vendor: 'Delta', description: 'Flight DEN to SFO and back',
        details: { from: 'DEN', to: 'SFO', departs: '2026-12-14', returns: '2026-12-17' } },
      { kind: 'lodging', date: '2026-12-17', amount_minor: 60000, account: card, vendor: 'Hotel Zed', details: { check_in: '2026-12-14', check_out: '2026-12-17' } },
      { kind: 'meal', date: '2026-12-15', amount_minor: 8000, account: personal, vendor: 'Tacos', details: { with_client: true } },
      { kind: 'meal', date: '2026-12-16', amount_minor: 2500, account: card, vendor: 'Cafe' },
      { kind: 'ground', date: '2026-12-14', amount_minor: 4000, account: card, vendor: 'Lyft', details: { type: 'rideshare' } },
      { kind: 'other', date: '2026-12-15', amount_minor: 1500, account: card, description: 'Conference wifi' },
    ]
    const r = (await q(`select save_trip(null, $1, $2::jsonb, '[]', $3::jsonb, 'due_to_owner') as r`, [alpha, JSON.stringify(info()), JSON.stringify(items)])).rows[0].r
    expect(r.items).toHaveLength(6)
    const reg = (await q(`select account_code, amount_minor::int as a, owner_treatment from expense_register where entity_id = $1 order by account_code, amount_minor`, [alpha])).rows
    expect(reg.map((x) => [x.account_code, x.a, x.owner_treatment])).toEqual([
      ['7000', 45000, null], ['7010', 60000, null], ['7020', 4000, null], ['7050', 1500, null], ['7110', 8000, 'due_to_owner'], ['7120', 2500, null],
    ])
    const t = (await q(`select name, travel_mode, locations, amount_minor::int as a, jsonb_array_length(items) as n from trip_log where id = $1`, [r.trip])).rows[0]
    expect(t).toEqual({ name: 'GDC 2027', travel_mode: 'fly', locations: info().locations, a: 121000, n: 6 })

    // Add a drive day later, then remove one meal: the log follows.
    await q(`select save_trip($1, null, $2::jsonb, $3::jsonb)`, [r.trip, JSON.stringify(info({ mode: 'drive' })),
      JSON.stringify([{ date: '2026-12-15', legs: [{ from: 'Hotel', to: 'Studio', miles_tenths: 100 }] }])])
    await q(`select remove_trip_cost($1)`, [r.items[3]])
    const t2 = (await q(`select travel_mode, miles_tenths as m, amount_minor::int as a, jsonb_array_length(items) as n from trip_log where id = $1`, [r.trip])).rows[0]
    // 10.0 mi x 72.5 = 7.25
    expect(t2).toEqual({ travel_mode: 'drive', m: 100, a: 121000 - 2500 + 725, n: 5 })

    // The same drive day can't be logged twice, and dates can't shrink past it.
    await q('savepoint s')
    await expect(q(`select save_trip($1, null, $2::jsonb, $3::jsonb)`, [r.trip, JSON.stringify(info()),
      JSON.stringify([{ date: '2026-12-15', legs: [{ from: 'A', to: 'B', miles_tenths: 10 }] }])])).rejects.toThrow(/already has a drive day/)
    await q('rollback to savepoint s')
    await expect(q(`select save_trip($1, null, $2::jsonb)`, [r.trip, JSON.stringify(info({ start: '2026-12-16' }))])).rejects.toThrow(/outside the new dates/)
    await q('rollback to savepoint s')

    // Removing the trip voids everything; nothing is left in the register or the review queue.
    await q(`select void_trip($1)`, [r.trip])
    expect((await q(`select coalesce(sum(amount_minor), 0)::int as n from expense_register where entity_id = $1`, [alpha])).rows[0].n).toBe(0)
    expect((await q(`select count(*)::int as n from source_transactions where review_status = 'unreviewed'`)).rows[0].n).toBe(0)
  })
})

test('a trip can start with no costs, and costs need an amount and a payer', async () => {
  await as(db, owner, async (q) => {
    const r = (await q(`select save_trip(null, $1, $2::jsonb) as r`, [alpha, JSON.stringify(info())])).rows[0].r
    expect((await q(`select amount_minor::int as a from trip_log where id = $1`, [r.trip])).rows[0].a).toBe(0)
    await q('savepoint s')
    await expect(q(`select save_trip($1, null, $2::jsonb, '[]', $3::jsonb)`, [r.trip, JSON.stringify(info()),
      JSON.stringify([{ kind: 'meal', date: '2026-12-15', account: card }])])).rejects.toThrow(/needs its amount/)
    await q('rollback to savepoint s')
    await expect(q(`select save_trip(null, $1, $2::jsonb)`, [alpha, JSON.stringify(info({ purpose: ' ' }))])).rejects.toThrow(/business purpose/)
  })
})

test('other people cannot add to or remove from a trip', async () => {
  const trip = await asCommit(db, owner, async (q) => (await q(`select save_trip(null, $1, $2::jsonb) as r`, [alpha, JSON.stringify(info())])).rows[0].r.trip)
  await as(db, stranger, async (q) => {
    await q('savepoint s')
    await expect(q(`select save_trip($1, null, $2::jsonb)`, [trip, JSON.stringify(info())])).rejects.toThrow(/not found or not accessible/)
    await q('rollback to savepoint s')
    await expect(q(`select save_trip(null, $1, $2::jsonb)`, [alpha, JSON.stringify(info())])).rejects.toThrow(/cannot log trips/)
  })
})
