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
    const n = await q('select count(*)::int as n from rental_entries where property_id = $1', [house])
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
