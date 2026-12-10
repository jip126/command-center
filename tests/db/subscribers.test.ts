// Subscriber metrics: aggregate counts only, isolated per business.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { as, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let stranger: string
let alpha: string
let beta: string

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  stranger = await createUser(db, { portfolioOwner: true })
  alpha = await createEntity(db, owner, 'Alpha Games LLC')
  beta = await createEntity(db, owner, 'Beta Apps LLC')
})
afterAll(async () => { await db?.close() })

const ins = `insert into subscriber_metrics (entity_id, product_id, source, period_start, period_end, dimension, dimension_value, active_subscribers)
             values ($1, $2, 'app_store', '2026-11-01', '2026-11-30', $3, $4, $5)`

test('stores group counts, replaces on re-import key, and keeps businesses apart', async () => {
  await as(db, owner, async (q) => {
    await q(ins, [alpha, null, 'country', 'Canada', 41])
    await q(ins, [alpha, null, 'country', 'United States', 120])
    await q('savepoint s')
    await expect(q(ins, [alpha, null, 'country', 'Canada', 42])).rejects.toThrow(/duplicate key/)
    await q('rollback to savepoint s')
    await q(`insert into subscriber_metrics (entity_id, source, period_start, period_end, dimension, dimension_value, active_subscribers)
             values ($1, 'app_store', '2026-11-01', '2026-11-30', 'country', 'Canada', 42)
             on conflict (entity_id, coalesce(product_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(offering_id, '00000000-0000-0000-0000-000000000000'::uuid), source, period_start, period_end, dimension, dimension_value)
             do update set active_subscribers = excluded.active_subscribers`, [alpha])
    expect((await q(`select active_subscribers from subscriber_metrics where dimension_value = 'Canada'`)).rows[0].active_subscribers).toBe(42)
  })
  expect(await as(db, stranger, async (q) => (await q('select count(*)::int as n from subscriber_metrics')).rows[0].n)).toBe(0)
})

test('refuses email-like values and products from another business', async () => {
  await as(db, owner, async (q) => {
    await q('savepoint s')
    await expect(q(ins, [alpha, null, 'city', 'someone@example.com', 1])).rejects.toThrow(/check/)
    await q('rollback to savepoint s')
    const game = (await q(`insert into products (entity_id, name, product_type) values ($1, 'Beta app', 'app') returning id`, [beta])).rows[0].id
    await expect(q(ins, [alpha, game, 'country', 'Mexico', 3])).rejects.toThrow(/same business/)
  })
})

test('offerings: tiers and add-ons per product, import per offering replaces its slice', async () => {
  await as(db, owner, async (q) => {
    const app = (await q(`insert into products (entity_id, name, product_type) values ($1, 'Puzzle app', 'app') returning id`, [beta])).rows[0].id
    const pro = (await q(`insert into product_offerings (entity_id, product_id, kind, name, price_minor, billing)
                          values ($1, $2, 'subscription', 'Pro monthly', 499, 'monthly') returning id`, [beta, app])).rows[0].id
    const pack = (await q(`insert into product_offerings (entity_id, product_id, kind, name, price_minor, billing)
                           values ($1, $2, 'add_on', 'Hint pack', 199, 'consumable') returning id`, [beta, app])).rows[0].id
    await q('savepoint s')
    await expect(q(`insert into product_offerings (entity_id, product_id, kind, name, billing) values ($1, $2, 'subscription', 'Bad', 'one_time')`, [beta, app]))
      .rejects.toThrow(/check/)
    await q('rollback to savepoint s')
    const call = `select import_subscriber_metrics($1, 'app_store', '2026-11-01', '2026-11-30', 'country', $2::jsonb) as n`
    const tiers = JSON.stringify([{ value: 'Canada', active: 10, new: 2 }, { value: 'Mexico', active: 4, revenue_minor: '1999' }])
    expect((await q(call, [pro, tiers])).rows[0].n).toBe(2)
    expect((await q(call, [pro, tiers])).rows[0].n).toBe(2)
    expect((await q(call, [pack, JSON.stringify([{ value: 'Canada', purchases: 30, buyers: 12, revenue_minor: '5970' }])])).rows[0].n).toBe(1)
    const rows = (await q(`select o.name, m.product_id, count(*)::int as n from subscriber_metrics m join product_offerings o on o.id = m.offering_id
                           group by o.name, m.product_id order by o.name`)).rows
    expect(rows).toEqual([{ name: 'Hint pack', product_id: app, n: 1 }, { name: 'Pro monthly', product_id: app, n: 2 }])
    await expect(q(`delete from product_offerings where id = $1`, [pack])).rejects.toThrow(/permission denied/)
  })
})
