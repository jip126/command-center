import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDb, type Db } from './harness'

let db: Db
beforeAll(async () => { db = await createTestDb() })
afterAll(async () => { await db?.close() })

test('migrations apply cleanly', async () => {
  const r = await db.admin.query(`select count(*)::int as n from information_schema.tables where table_schema = 'public'`)
  expect(r.rows[0].n).toBeGreaterThan(15)
})
