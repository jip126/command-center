// M7: backup settings, history and the overdue reminder.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { as, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let viewer: string
const recipient = 'age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p'

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  viewer = await createUser(db)
  const e = await createEntity(db, owner, 'Alpha Games LLC')
  await db.admin.query(`insert into entity_memberships (user_id, entity_id, role) values ($1, $2, 'viewer')`, [viewer, e])
})
afterAll(async () => { await db?.close() })

test('only a valid age public key can be saved, by a portfolio owner', async () => {
  await as(db, owner, async (q) => {
    await q('savepoint s')
    await expect(q(`insert into backup_settings (age_recipient) values ('AGE-SECRET-KEY-1ABC')`)).rejects.toThrow(/check/)
    await q('rollback to savepoint s')
    await q(`insert into backup_settings (age_recipient) values ($1)`, [recipient])
    expect((await q('select updated_by from backup_settings')).rows[0].updated_by).toBe(owner)
  })
  await expect(as(db, viewer, (q) => q(`insert into backup_settings (age_recipient) values ($1)`, [recipient]))).rejects.toThrow(/row-level security/)
})

test('backup history is written by the job, readable by owners only, and an overdue backup raises a reminder', async () => {
  await db.admin.query(`insert into backup_settings (age_recipient) values ($1)`, [recipient])
  const counts = (await db.admin.query('select public.backup_row_counts() as c')).rows[0].c
  expect(counts.legal_entities).toBe(1)
  await db.admin.query(`insert into backup_runs (started_at, finished_at, status, file_name, row_counts, restore_test)
                        values (now() - interval '10 days', now() - interval '10 days', 'ok', 'b.tar.gz.age', $1, 'passed')`, [counts])
  await as(db, owner, async (q) => {
    expect((await q('select count(*)::int as n from backup_runs')).rows[0].n).toBe(1)
    await q('select refresh_notifications()')
    expect((await q(`select title from notifications where kind = 'backup'`)).rows[0].title).toMatch(/^Last backup was/)
  })
  expect(await as(db, viewer, async (q) => (await q('select count(*)::int as n from backup_runs')).rows[0].n)).toBe(0)
  await expect(as(db, owner, (q) => q(`insert into backup_runs (started_at, status) values (now(), 'ok')`))).rejects.toThrow(/permission denied/)
})
