// M1: entities, ownership, registrations and row level security.
// Acceptance scenarios 1, 2, 3, 4 and 17 (database level).
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { as, asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let alice: string // portfolio owner of entity A
let bob: string // a different user with entity B only
let entityA: string
let entityB: string

beforeAll(async () => {
  db = await createTestDb()
  alice = await createUser(db, { portfolioOwner: true })
  bob = await createUser(db, { portfolioOwner: true })
  entityA = await createEntity(db, alice, 'Alpha Games LLC')
  entityB = await createEntity(db, bob, 'Beta Apps LLC')
  await asCommit(db, alice, async (q) => {
    await q(`insert into entity_identifiers (entity_id, kind, value) values ($1, 'ein', '12-3456789')`, [entityA])
    await q(`insert into products (entity_id, name, product_type) values ($1, 'Puzzle Quest', 'game')`, [entityA])
  })
  await asCommit(db, bob, async (q) => {
    await q(`insert into entity_identifiers (entity_id, kind, value) values ($1, 'ein', '98-7654321')`, [entityB])
  })
})
afterAll(async () => { await db?.close() })

const tables = [
  'legal_entities', 'entity_identifiers', 'products', 'entity_memberships', 'accounts',
  'jurisdiction_registrations', 'ownership_interests', 'audit_log',
]

describe('Scenario 1 and 17: independent entities stay isolated', () => {
  test('each owner sees only their own entity', async () => {
    const seen = await as(db, alice, async (q) => (await q('select legal_name from legal_entities')).rows)
    expect(seen.map((r) => r.legal_name)).toEqual(['Alpha Games LLC'])
  })

  test.each(tables)('no rows of entity B are readable by alice in %s', async (table) => {
    const col = table === 'legal_entities' ? 'id' : table === 'ownership_interests' ? 'owned_entity_id' : 'entity_id'
    const n = await as(db, alice, async (q) =>
      (await q(`select count(*)::int as n from ${table} where ${col} = $1`, [entityB])).rows[0].n)
    expect(n).toBe(0)
  })

  test('alice cannot write into entity B', async () => {
    await expect(
      as(db, alice, (q) => q(`insert into products (entity_id, name, product_type) values ($1, 'x', 'app')`, [entityB])),
    ).rejects.toThrow(/row-level security/)
    const updated = await as(db, alice, async (q) =>
      (await q(`update legal_entities set legal_name = 'hijacked' where id = $1`, [entityB])).rowCount)
    expect(updated).toBe(0)
    const deleted = await as(db, alice, async (q) =>
      (await q(`delete from entity_identifiers where entity_id = $1`, [entityB])).rowCount)
    expect(deleted).toBe(0)
  })

  test('alice cannot grant herself access to entity B', async () => {
    await expect(
      as(db, alice, (q) =>
        q(`insert into entity_memberships (user_id, entity_id, role) values ($1, $2, 'owner')`, [alice, entityB])),
    ).rejects.toThrow(/row-level security/)
  })

  test('the anonymous role sees nothing', async () => {
    await expect(as(db, null, (q) => q('select * from legal_entities'))).rejects.toThrow(/permission denied/)
  })

  test('a session without MFA sees nothing, even for its own entity', async () => {
    const n = await as(db, alice, async (q) => (await q('select count(*)::int as n from legal_entities')).rows[0].n,
      { aal: 'aal1' })
    expect(n).toBe(0)
    await expect(as(db, alice, (q) => q(`select create_legal_entity('No MFA LLC')`), { aal: 'aal1' }))
      .rejects.toThrow(/MFA/)
  })

  test('a user who is not a portfolio owner cannot create entities', async () => {
    const carol = await createUser(db)
    await expect(as(db, carol, (q) => q(`select create_legal_entity('Carol LLC')`))).rejects.toThrow(/portfolio owner/)
  })

  test('a new user has no access to any entity by default', async () => {
    const dave = await createUser(db)
    const n = await as(db, dave, async (q) => (await q('select count(*)::int as n from legal_entities')).rows[0].n)
    expect(n).toBe(0)
  })

  test('viewers cannot read the EIN, accountants can', async () => {
    const viewer = await createUser(db)
    const accountant = await createUser(db)
    await asCommit(db, alice, async (q) => {
      await q(`insert into entity_memberships (user_id, entity_id, role) values ($1, $2, 'viewer'), ($3, $2, 'accountant')`,
        [viewer, entityA, accountant])
    })
    const v = await as(db, viewer, async (q) => (await q('select count(*)::int as n from entity_identifiers')).rows[0].n)
    const a = await as(db, accountant, async (q) => (await q('select count(*)::int as n from entity_identifiers')).rows[0].n)
    expect(v).toBe(0)
    expect(a).toBe(1)
    // A viewer can read the entity but cannot change it.
    const updated = await as(db, viewer, async (q) =>
      (await q(`update legal_entities set description = 'x' where id = $1`, [entityA])).rowCount)
    expect(updated).toBe(0)
  })
})

describe('Scenario 2: multi-state registration does not duplicate entities', () => {
  test('a Florida LLC registered in Virginia is one entity with two jurisdiction records', async () => {
    const result = await as(db, alice, async (q) => {
      await q(`insert into jurisdiction_registrations (entity_id, jurisdiction, kind, status)
               values ($1, 'FL', 'formation', 'active'), ($1, 'VA', 'foreign_qualification', 'in_progress')`, [entityA])
      const entities = (await q('select count(*)::int as n from legal_entities')).rows[0].n
      const regs = (await q('select jurisdiction from jurisdiction_registrations where entity_id = $1 order by 1', [entityA])).rows
      return { entities, regs: regs.map((r) => r.jurisdiction) }
    })
    expect(result.entities).toBe(1)
    expect(result.regs).toEqual(['FL', 'VA'])
  })
})

describe('Entities that are not formed yet', () => {
  test('need no EIN, entity type or formation details', async () => {
    const id = await asCommit(db, alice, async (q) =>
      (await q(`select create_legal_entity('Future Studio', 'development', 'not_formed') as id`)).rows[0].id)
    const row = await as(db, alice, async (q) =>
      (await q('select formation_status, entity_type_id from legal_entities where id = $1', [id])).rows[0])
    expect(row).toEqual({ formation_status: 'not_formed', entity_type_id: null })
  })

  test('a formed entity must record its type and jurisdiction', async () => {
    await expect(as(db, alice, (q) => q(`select create_legal_entity('Half Formed LLC', 'formation', 'formed')`)))
      .rejects.toThrow(/formed_entities_have_formation_details/)
  })
})

describe('Scenarios 3 and 4: future holding company and ownership history', () => {
  test('a holding company is added later without recreating the subsidiary, and history is kept', async () => {
    await as(db, alice, async (q) => {
      // Alice owns the LLC directly from formation: recorded automatically when it was created.
      const auto = (await q(`select owner_party_id, economic_pct::text, effective_from::text from ownership_interests where owned_entity_id = $1`, [entityA])).rows
      expect(auto).toHaveLength(1)
      expect(auto[0]).toMatchObject({ economic_pct: '100.000000', effective_from: '2026-01-15' })
      const person = auto[0].owner_party_id
      expect((await q('select user_id from parties where id = $1', [person])).rows[0].user_id).toBe(alice)
      const before = (await q('select count(*)::int as n from journal_entries')).rows[0].n

      // Years later a holding company is formed and takes over ownership.
      const holdco = (await q(`select create_legal_entity('Alice Holdings Inc', 'formation', 'in_formation') as id`)).rows[0].id
      // The new holding company is also owned by Alice automatically, from the day it was added.
      expect((await q('select owner_party_id from ownership_interests where owned_entity_id = $1', [holdco])).rows
        .map((r) => r.owner_party_id)).toEqual([person])
      await q(`update ownership_interests set effective_to = '2028-07-01'
               where owner_party_id = $1 and owned_entity_id = $2 and effective_to is null`, [person, entityA])
      await q(`insert into ownership_interests (owner_party_id, owned_entity_id, economic_pct, voting_pct, effective_from)
               values ($1, $2, 100, 100, '2028-07-01')`, [holdco, entityA])

      // The subsidiary is the same record, with the same id and data.
      const llc = (await q('select id, legal_name from legal_entities where id = $1', [entityA])).rows[0]
      expect(llc.legal_name).toBe('Alpha Games LLC')

      const owner2027 = (await q(`select owner_party_id from ownership_as_of($1, '2027-06-30')`, [entityA])).rows
      const owner2029 = (await q(`select owner_party_id from ownership_as_of($1, '2029-01-01')`, [entityA])).rows
      expect(owner2027.map((r) => r.owner_party_id)).toEqual([person])
      expect(owner2029.map((r) => r.owner_party_id)).toEqual([holdco])

      // Both rows survive as history.
      const all = (await q('select count(*)::int as n from ownership_interests where owned_entity_id = $1', [entityA])).rows[0].n
      expect(all).toBe(2)

      // Ownership changes do not create or move any accounting records.
      const after = (await q('select count(*)::int as n from journal_entries')).rows[0].n
      expect(after).toBe(before)
    })
  })

  test('past ownership cannot be rewritten or deleted', async () => {
    await as(db, alice, async (q) => {
      const person = (await q(`insert into parties (kind, display_name) values ('person', 'Someone') returning id`)).rows[0].id
      const row = (await q(`insert into ownership_interests (owner_party_id, owned_entity_id, economic_pct, effective_from)
                             values ($1, $2, 10, '2026-02-01') returning id`, [person, entityA])).rows[0].id
      await expect(q(`update ownership_interests set economic_pct = 20 where id = $1`, [row])).rejects.toThrow(/cannot be rewritten/)
    })
    await expect(as(db, alice, (q) => q(`delete from ownership_interests`))).rejects.toThrow(/permission denied/)
  })

  test('circular ownership is rejected, directly and through a chain', async () => {
    await as(db, alice, async (q) => {
      const x = (await q(`select create_legal_entity('X Holdings', 'development', 'not_formed') as id`)).rows[0].id
      const y = (await q(`select create_legal_entity('Y Sub', 'development', 'not_formed') as id`)).rows[0].id
      const z = (await q(`select create_legal_entity('Z Sub', 'development', 'not_formed') as id`)).rows[0].id
      await q(`insert into ownership_interests (owner_party_id, owned_entity_id, economic_pct, effective_from) values ($1, $2, 100, '2026-01-01')`, [x, y])
      await q(`insert into ownership_interests (owner_party_id, owned_entity_id, economic_pct, effective_from) values ($1, $2, 100, '2026-01-01')`, [y, z])
      await expect(q(`savepoint s; insert into ownership_interests (owner_party_id, owned_entity_id, economic_pct, effective_from) values ('${y}', '${x}', 50, '2026-06-01')`))
        .rejects.toThrow(/Ownership cycle/)
      await q('rollback to savepoint s')
      await expect(q(`insert into ownership_interests (owner_party_id, owned_entity_id, economic_pct, effective_from) values ($1, $2, 50, '2026-06-01')`, [z, x]))
        .rejects.toThrow(/Ownership cycle/)
    })
  })

  test('an entity cannot own itself', async () => {
    await expect(as(db, alice, (q) =>
      q(`insert into ownership_interests (owner_party_id, owned_entity_id, economic_pct, effective_from) values ($1, $1, 100, '2026-01-01')`, [entityA])))
      .rejects.toThrow(/check constraint/)
  })
})

describe('Audit log', () => {
  test('changes are recorded with before and after values', async () => {
    await asCommit(db, alice, (q) => q(`update legal_entities set description = 'Mobile puzzle games' where id = $1`, [entityA]))
    const row = await as(db, alice, async (q) =>
      (await q(`select actor_user_id, old_data->>'description' as before, new_data->>'description' as after
                from audit_log where table_name = 'legal_entities' and action = 'UPDATE' and entity_id = $1
                order by id desc limit 1`, [entityA])).rows[0])
    expect(row).toEqual({ actor_user_id: alice, before: null, after: 'Mobile puzzle games' })
  })

  test('nobody can edit or delete audit entries through the API', async () => {
    await expect(as(db, alice, (q) => q(`update audit_log set note = 'x'`))).rejects.toThrow(/permission denied/)
    await expect(as(db, alice, (q) => q(`delete from audit_log`))).rejects.toThrow(/permission denied/)
    await expect(as(db, alice, (q) => q(`insert into audit_log (table_name, action) values ('x', 'EVENT')`))).rejects.toThrow(/permission denied/)
  })

  test('secret-looking fields are redacted', async () => {
    const r = await db.admin.query(`select private.redact('{"access_token":"abc","name":"ok"}'::jsonb) as j`)
    expect(r.rows[0].j).toEqual({ access_token: '[redacted]', name: 'ok' })
  })
})
