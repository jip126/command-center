// Expenses already logged can become a CODB item's bills (Patrick 2026-12-25).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { as, asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let other: string
let alpha: string
let card: string
const sql = readFileSync(join(import.meta.dirname, '../../supabase/migrations/20261225183000_expenses_as_codb_bills.sql'), 'utf8')
const move = sql.slice(sql.indexOf('do $$'))

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  other = await createUser(db)
  alpha = await createEntity(db, owner, 'Alpha Games LLC')
  card = await asCommit(db, owner, async (q) =>
    (await q(`insert into financial_accounts (ownership, nickname, account_type) values ('personal', 'My card', 'credit_card') returning id`)).rows[0].id)
})
afterAll(async () => { await db?.close() })

test('logged OpenAI and Anthropic expenses become their items\' bills, once, with receipts', async () => {
  await asCommit(db, owner, async (q) => {
    const acct = async (code: string) => (await q(`select id from accounts where entity_id = $1 and code = $2`, [alpha, code])).rows[0].id
    const spend = async (date: string, amount: number, vendor: string, code = '7430', receipt = false) => {
      const id = (await q(`select record_manual_expense($1, $2, $3, 'Monthly plan', $4, $5, null, $6, 'due_to_owner', null, null, true) as id`,
        [card, date, amount, alpha, await acct(code), vendor])).rows[0].id
      if (receipt) {
        const doc = (await q(`select create_document($1, 'Receipt', 'receipt', false, null, null, null) as id`, [alpha])).rows[0].id
        await q('select attach_receipt($1, $2)', [id, doc])
      }
    }
    const bill = async (name: string, vendor: string | null, due: string | null) => {
      const id = (await q(`insert into shared_bills (name, vendor, category_code, next_due_date, paying_financial_account_id, tracked_since)
                           values ($1, $2, '7430', $3, $4, '2026-10-01') returning id`, [name, vendor, due, card])).rows[0].id
      await q('insert into shared_bill_members (bill_id, entity_id) values ($1, $2)', [id, alpha])
      return id
    }
    await bill('ChatGPT', 'OpenAI', '2026-12-05')
    const claude = await bill('Anthropic', null, null)
    await spend('2026-09-05', 2000, 'OpenAI, LLC', '7490', true) // another category, before it was tracked
    await spend('2026-12-05', 2000, 'Open AI', '7430', true)
    await spend('2026-11-08', 20000, 'Claude.ai', '7430', true)
    await spend('2026-11-09', 20000, 'Claude.ai') // the same amount again: left to decide
    await q(`select pay_shared_bill($1, '2026-12-08', 20000, null, 'due_to_owner')`, [claude])
    await spend('2026-12-08', 20000, 'Anthropic', '7430', true) // December is already on the item
    await spend('2026-12-09', 4500, 'Office shop', '7510')
  })
  const total = async () => (await db.admin.query(`select sum(amount_minor)::int as n from expense_register where not is_voided`)).rows[0].n
  const before = await total()
  await db.admin.query(move)
  await db.admin.query(move) // again: changes nothing
  expect(await total()).toBe(before)
  const pays = async () => (await db.admin.query(`select b.name || ' ' || to_char(s.period_month, 'MM') as k, s.amount_minor::int as a, s.has_bill as h
    from shared_bill_payment_status s join shared_bills b on b.id = s.bill_id where s.voided_at is null order by k`)).rows.map((r) => [r.k, r.a, r.h])
  expect(await pays()).toEqual([['Anthropic 11', 20000, true], ['Anthropic 12', 20000, false], ['ChatGPT 09', 2000, true], ['ChatGPT 12', 2000, true]])
  expect((await db.admin.query(`select account_code as c from expense_register where not is_voided and vendor = 'OpenAI, LLC'`)).rows).toEqual([{ c: '7430' }])
  const chatgpt = (await db.admin.query(`select tracked_since::text as t, next_due_date::text as d from shared_bills where name = 'ChatGPT'`)).rows[0]
  expect(chatgpt).toEqual({ t: '2026-09-01', d: '2027-01-05' })

  // What's left is offered on the CODB page; replacing drops the double.
  await as(db, owner, async (q) => {
    const left = (await q(`select *, paid_on::text as d from codb_expense_matches()`)).rows
    expect(left.map((r) => [r.bill_name, r.d, r.same_amount_payment !== null])).toEqual([['Anthropic', '2026-11-09', true], ['Anthropic', '2026-12-08', true]])
    const dec = left[1]
    await q('select use_expense_as_bill($1, $2, $3, $4)', [dec.detail_id, dec.bill_id, dec.period_month, dec.same_amount_payment])
    expect((await pays())[1]).toEqual(['Anthropic 12', 20000, true])
    expect(await total()).toBe(before - 20000)
    expect((await q('select count(*)::int as n from codb_expense_matches()')).rows[0].n).toBe(1)
  })
  await as(db, other, async (q) => {
    expect((await q('select * from codb_expense_matches()')).rows).toEqual([])
  })
})

test('someone without access cannot turn an expense into a bill', async () => {
  const d = (await db.admin.query(`select d.id, b.id as bill from expense_details d, shared_bills b where d.vendor = 'Office shop' limit 1`)).rows[0]
  await as(db, other, async (q) => {
    await expect(q('select use_expense_as_bill($1, $2)', [d.id, d.bill])).rejects.toThrow(/not found/)
  })
})
