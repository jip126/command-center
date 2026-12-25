// Google Flow AI, $19.99 a month (Patrick 2026-12-25).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let beta: string
let card: string
const sql = readFileSync(join(import.meta.dirname, '../../supabase/migrations/20261225180000_google_flow_ai.sql'), 'utf8')

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  await createEntity(db, owner, 'Alpha Games LLC')
  beta = await createEntity(db, owner, 'Beta LLC')
  card = await asCommit(db, owner, async (q) =>
    (await q(`insert into financial_accounts (ownership, nickname, account_type) values ('personal', 'My card', 'credit_card') returning id`)).rows[0].id)
})
afterAll(async () => { await db?.close() })

test('adds one monthly item like the Anthropic one, payable by the owner; a second run changes nothing', async () => {
  await asCommit(db, owner, async (q) => {
    const id = (await q(`insert into shared_bills (name, category_code, typical_amount_minor, paying_financial_account_id)
                         values ('Anthropic', '7430', 20000, $1) returning id`, [card])).rows[0].id
    await q('insert into shared_bill_members (bill_id, entity_id) values ($1, $2)', [id, beta])
  })
  await db.admin.query(sql)
  await db.admin.query(sql)
  const rows = await asCommit(db, owner, async (q) => (await q(`select b.id, b.typical_amount_minor::int as amount, b.billing_frequency, b.category_code,
      b.tracked_since::text, b.status, b.paying_financial_account_id as account, m.entity_id
    from shared_bills b left join shared_bill_members m on m.bill_id = b.id where b.name = 'Google Flow AI'`)).rows)
  expect(rows).toEqual([{ id: expect.any(String), amount: 1999, billing_frequency: 'monthly', category_code: '7430',
    tracked_since: '2026-12-01', status: 'active', account: card, entity_id: beta }])
  expect((await db.admin.query('select count(*)::int as n from shared_bill_payments')).rows[0].n).toBe(0)

  await asCommit(db, owner, async (q) => q(`select pay_shared_bill($1, '2026-12-25', 1999, null, 'due_to_owner', '2026-12-01')`, [rows[0].id]))
  const paid = await db.admin.query('select entity_id, amount_minor::int as amount from shared_bill_payment_status where bill_id = $1', [rows[0].id])
  expect(paid.rows).toEqual([{ entity_id: beta, amount: 1999 }])
})
