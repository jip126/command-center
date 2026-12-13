// Rental properties: personal, owner-only, kept apart from the businesses.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { as, asCommit, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let other: string
let house: string

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  other = await createUser(db)
  house = await asCommit(db, owner, async (q) =>
    (await q(`select id from rental_properties`)).rows[0].id as string)
})
afterAll(async () => { await db?.close() })

test('the owner logs rent, expenses and a split mortgage payment', async () => {
  await as(db, owner, async (q) => {
    await q(`insert into rental_entries (property_id, entry_date, category, amount_minor) values ($1, '2026-12-01', 'rent', 180000)`, [house])
    for (const [c, a] of [['mortgage_interest', 70000], ['mortgage_principal', 30000], ['escrow', 25000]] as const) {
      await q(`insert into rental_entries (property_id, entry_date, category, amount_minor, group_id)
               values ($1, '2026-12-01', $2, $3, '00000000-0000-0000-0000-000000000001')`, [house, c, a])
    }
    const n = await q('select count(*)::int as n from rental_entries where property_id = $1 and created_by is not null', [house])
    expect(n.rows[0].n).toBe(4)
    await expect(q(`insert into rental_entries (property_id, entry_date, category, amount_minor) values ($1, '2026-12-01', 'gambling', 1)`, [house]))
      .rejects.toThrow()
  })
})

test('entries cannot be deleted, only voided', async () => {
  await as(db, owner, async (q) => {
    const id = (await q(`insert into rental_entries (property_id, entry_date, category, amount_minor) values ($1, '2026-12-02', 'repairs', 5000) returning id`, [house])).rows[0].id
    await expect(q('delete from rental_entries where id = $1', [id])).rejects.toThrow()
  })
  await as(db, owner, async (q) => {
    const id = (await q(`insert into rental_entries (property_id, entry_date, category, amount_minor) values ($1, '2026-12-02', 'repairs', 5000) returning id`, [house])).rows[0].id
    await q('update rental_entries set voided_at = now() where id = $1', [id])
  })
})

test('other users and non-MFA sessions see nothing', async () => {
  await as(db, other, async (q) => {
    expect((await q('select * from rental_properties')).rows).toHaveLength(0)
    await expect(q(`insert into rental_properties (name) values ('x')`)).rejects.toThrow()
  })
  await as(db, owner, async (q) => {
    expect((await q('select * from rental_properties')).rows).toHaveLength(0)
  }, { aal: 'aal1' })
})

test('the property is not a business and does not appear among them', async () => {
  await as(db, owner, async (q) => {
    expect((await q('select * from legal_entities')).rows).toHaveLength(0)
  })
})

test('an export of only the rental can be logged by the owner', async () => {
  await as(db, owner, async (q) => {
    await q(`insert into cpa_exports (entity_ids, rental_property_ids, period_from, period_to, formats, file_name)
             values ('{}', array[$1]::uuid[], '2026-01-01', '2026-12-31', '{pdf}', 'x.zip')`, [house])
    await expect(q(`insert into cpa_exports (entity_ids, period_from, period_to, formats, file_name)
             values ('{}', '2026-01-01', '2026-12-31', '{pdf}', 'x.zip')`)).rejects.toThrow()
  })
  await as(db, other, async (q) => {
    await expect(q(`insert into cpa_exports (entity_ids, rental_property_ids, period_from, period_to, formats, file_name)
             values ('{}', array[$1]::uuid[], '2026-01-01', '2026-12-31', '{pdf}', 'x.zip')`, [house])).rejects.toThrow()
  })
})

test('the history Patrick gave is loaded once, with the catch-up water payment spread over Jun-Nov', async () => {
  await as(db, owner, async (q) => {
    const sums = (await q(`select category, count(*)::int as n, sum(amount_minor)::bigint as total from rental_entries
                            where property_id = $1 and created_by is null group by category order by category`, [house])).rows
    expect(sums.find((r) => r.category === 'rent')).toEqual({ category: 'rent', n: 12, total: '2400000' })
    const water = (await q(`select to_char(period_month, 'YYYY-MM') as m, amount_minor::int as a from rental_entries e
                            join rental_bills b on b.id = e.bill_id where b.name = 'Water and sewer' order by period_month`)).rows
    expect(water.map((w) => w.m)).toEqual(['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'])
    expect(water.slice(2, 8).reduce((s, w) => s + w.a, 0)).toBe(74572)
    const elec = (await q(`select sum(amount_minor)::int as t from rental_entries e join rental_bills b on b.id = e.bill_id where b.name = 'Electricity'`)).rows[0].t
    expect(elec).toBe(15895 + 23450 + 31504 + 32011 + 29782 + 22110 + 15378)
    const net = (await q(`select count(*)::int as n, min(entry_date)::text as d from rental_entries e join rental_bills b on b.id = e.bill_id where b.name = 'Internet'`)).rows[0]
    expect(net).toEqual({ n: 6, d: '2026-05-08' })
    const prop = (await q('select monthly_rent_minor::int as r, mortgage_payment_minor::int as mp from rental_properties where id = $1', [house])).rows[0]
    expect(prop).toEqual({ r: 200000, mp: 165000 })
  })
})

test('lawn care and cleaning are logged for Jan-Nov, and rent for all of 2026', async () => {
  await as(db, owner, async (q) => {
    const r = (await q(`select b.name, count(*)::int as n, sum(e.amount_minor)::int as t from rental_entries e join rental_bills b on b.id = e.bill_id
                         where b.name in ('Lawn care', 'Cleaning') group by b.name order by b.name`)).rows
    expect(r).toEqual([{ name: 'Cleaning', n: 11, t: 11 * 16100 }, { name: 'Lawn care', n: 11, t: 11 * 5000 }])
    expect((await q(`select count(*)::int as n, sum(amount_minor)::int as t from rental_entries where category = 'rent' and created_by is null`)).rows[0]).toEqual({ n: 12, t: 2400000 })
  })
})

test('a rental trip posts mileage and costs as travel, and can be added to', async () => {
  await as(db, owner, async (q) => {
    await q(`insert into mileage_rates (year, rate_tenth_cents) values (2026, 725) on conflict (year) do nothing`)
    const info = { name: 'Lawn and repairs', purpose: 'Fix the fence', start: '2026-12-05', end: '2026-12-07', mode: 'drive', locations: [{ city: 'Ladson', region: 'SC', country: '' }] }
    const days = [{ date: '2026-12-05', legs: [{ from: 'Home', to: 'Ladson', miles_tenths: 2500 }] }]
    const items = [{ kind: 'lodging', date: '2026-12-07', amount_minor: '15000', vendor: 'Hampton Inn', description: 'Lodging', details: { check_in: '2026-12-05' }, paid_with: 'Personal card' }]
    const res = (await q('select public.save_rental_trip(null, $1, $2, $3, $4) as r', [house, info, JSON.stringify(days), JSON.stringify(items)])).rows[0].r
    expect(res.days).toHaveLength(1)
    const rows = (await q(`select trip_kind, category, amount_minor::int as a from rental_entries where trip_id = $1 order by trip_kind`, [res.trip])).rows
    expect(rows).toEqual([{ trip_kind: 'drive', category: 'travel', a: 18125 }, { trip_kind: 'lodging', category: 'travel', a: 15000 }])
    await expect(q('select public.save_rental_trip($1, $2, $3, $4, $5)', [res.trip, house, info, JSON.stringify(days), '[]'])).rejects.toThrow(/already has a drive day/)
  })
  await as(db, other, async (q) => {
    await expect(q(`select public.save_rental_trip(null, $1, '{"purpose":"x","start":"2026-12-01","end":"2026-12-01"}', '[]', '[]')`, [house])).rejects.toThrow()
  })
})
