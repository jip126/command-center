// CODB bills keep their files, and a second payment in a month counts for the next (Patrick 2026-12-25).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { as, asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let other: string
let alpha: string
let beta: string
let card: string
type Q = (s: string, p?: unknown[]) => Promise<{ rows: Record<string, any>[] }>
const sql = readFileSync(join(import.meta.dirname, '../../supabase/migrations/20261225210000_codb_receipts_and_rollover.sql'), 'utf8')
const repair = sql.slice(sql.lastIndexOf('do $$'))

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  other = await createUser(db)
  alpha = await createEntity(db, owner, 'Alpha Games LLC')
  beta = await createEntity(db, owner, 'Beta Apps LLC')
  card = await asCommit(db, owner, async (q) =>
    (await q(`insert into financial_accounts (ownership, nickname, account_type) values ('personal', 'My card', 'credit_card') returning id`)).rows[0].id)
})
afterAll(async () => { await db?.close() })

const makeBill = async (q: Q, name: string) => {
  const id = (await q(`insert into shared_bills (name, vendor, category_code, paying_financial_account_id, tracked_since)
                       values ($1, $1, '7430', $2, '2026-10-01') returning id`, [name, card])).rows[0].id
  await q('insert into shared_bill_members (bill_id, entity_id) values ($1, $2)', [id, alpha])
  return id as string
}
const pay = async (q: Q, bill: string, date: string, amount: number) =>
  (await q(`select pay_shared_bill($1, $2, $3, null, 'due_to_owner') as id`, [bill, date, amount])).rows[0].id as string
const file = async (q: Q, entity: string, title: string, date: string) => {
  const id = (await q(`select create_document($1, $2, 'receipt', false, $3, null, null) as id`, [entity, title, date])).rows[0].id as string
  await q(`select add_document_version($1, $2, 'scan.pdf', 'application/pdf', 10, null)`, [id, `${entity}/${id}/11111111-1111-4111-8111-111111111111/scan.pdf`])
  return id
}
/** A receipt filed under another business, as older edits left them. */
const putOn = (payment: string, doc: string) => db.admin.query(
  `update expense_details d set receipt_document_id = $2 from shared_bill_payments p where p.source_transaction_id = d.source_transaction_id and p.id = $1`, [payment, doc])
const pays = async (name: string) => (await db.admin.query(`select to_char(s.period_month, 'YYYY-MM') as m, s.amount_minor::int as a, s.paid_on::text as d, s.bill_document_id as doc
  from shared_bill_payment_status s join shared_bills b on b.id = s.bill_id where b.name = $1 and s.voided_at is null order by 1, 3`, [name])).rows.map((r) => [r.m, r.a, r.d, r.doc])

test('editing a bill keeps a file that was filed under another business', async () => {
  await db.admin.query('begin')
  await db.admin.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: owner, role: 'authenticated', aal: 'aal2' })])
  const q: Q = (s, p) => db.admin.query(s, p)
  const bill = await makeBill(q, 'Fiber Co')
  const id = await pay(q, bill, '2026-11-05', 5000)
  const doc = await file(q, beta, 'Bill: Fiber', '2026-11-05')
  await putOn(id, doc)
  await q(`select update_shared_bill_payment($1, '2026-11-05', 6000, $2, 'due_to_owner')`, [id, card])
  expect(await pays('Fiber Co')).toEqual([['2026-11', 6000, '2026-11-05', doc]])
  const d = (await q(`select d.entity_id as a, v.entity_id as b from documents d join document_versions v on v.document_id = d.id where d.id = $1`, [doc])).rows[0]
  expect(d).toEqual({ a: alpha, b: alpha })
  await db.admin.query('rollback')
})

test('the repair gives bills their files back and moves the December doubles to January 2027', async () => {
  const ids = await asCommit(db, owner, async (q) => {
    const claude = await makeBill(q, 'Anthropic')
    const openai = await makeBill(q, 'OpenAI')
    const spend = async (date: string, amount: number, vendor: string, doc?: string) => {
      const cat = (await q(`select id from accounts where entity_id = $1 and code = '7430'`, [alpha])).rows[0].id
      const d = (await q(`select record_manual_expense($1, $2, $3, 'Plan', $4, $5, null, $6, 'due_to_owner', null, null, true) as id`, [card, date, amount, alpha, cat, vendor])).rows[0].id
      if (doc) await q('select attach_receipt($1, $2)', [d, doc])
    }
    const lost = await file(q, beta, 'Bill: AI', '2026-11-08')
    const nov = await pay(q, claude, '2026-11-08', 20000)
    await pay(q, claude, '2026-12-08', 20000)
    const today = await pay(q, claude, '2026-12-25', 20000)
    const stored = await file(q, beta, 'Receipt: Claude', '2026-12-09')
    const todays = await file(q, alpha, 'Bill: Today', '2026-12-25')
    await q(`select attach_receipt(d.id, $2) from expense_details d join shared_bill_payments p using (source_transaction_id) where p.id = $1`, [today, todays])
    await pay(q, openai, '2026-12-04', 2000)
    const plain = await file(q, alpha, 'Receipt: x', '2026-12-24')
    await spend('2026-12-24', 2000, 'OpenAI', plain) // still an ordinary expense
    return { nov, lost, stored, todays, plain }
  })
  // As it happened: the file was under another business when the bill was edited, and dropped.
  await putOn(ids.nov, ids.lost)
  await asCommit(db, owner, async (q) => { await q(`select update_shared_bill_payment($1, '2026-11-08', 20000, $2, 'due_to_owner')`, [ids.nov, card]) })
  await db.admin.query(`update expense_details d set receipt_document_id = null from shared_bill_payments p
    where p.source_transaction_id = d.source_transaction_id and d.status = 'posted' and p.period_month = '2026-11-01' and p.voided_at is null`)
  const total = async () => (await db.admin.query(`select sum(amount_minor)::int as n from expense_register where not is_voided`)).rows[0].n
  const before = await total()
  await db.admin.query(repair)
  const want = {
    claude: [['2026-11', 20000, '2026-11-08', ids.lost], ['2026-12', 20000, '2026-12-08', ids.stored], ['2027-01', 20000, '2026-12-25', ids.todays]],
    openai: [['2026-12', 2000, '2026-12-04', null], ['2027-01', 2000, '2026-12-24', ids.plain]],
  }
  expect({ claude: await pays('Anthropic'), openai: await pays('OpenAI') }).toEqual(want)
  await db.admin.query(repair) // again: changes nothing
  expect({ claude: await pays('Anthropic'), openai: await pays('OpenAI') }).toEqual(want)
  expect(await total()).toBe(before)
})

test('a stored file can be picked for a bill, by the owner only, and only while it is free', async () => {
  const doc = await asCommit(db, owner, (q) => file(q, beta, 'Receipt: ChatGPT', '2026-10-30'))
  const payment = (await db.admin.query(`select p.id from shared_bill_payments p join shared_bills b on b.id = p.bill_id
    where b.name = 'OpenAI' and p.period_month = '2026-12-01' and p.voided_at is null`)).rows[0].id
  await as(db, other, async (q) => {
    expect((await q('select * from stored_receipts_for_bill($1)', [payment])).rows).toEqual([])
    await expect(q('select use_stored_receipt($1, $2)', [payment, doc])).rejects.toThrow(/not found/)
  })
  await as(db, owner, async (q) => {
    expect((await q('select document_id, likely from stored_receipts_for_bill($1)', [payment])).rows).toEqual([{ document_id: doc, likely: true }])
    await q('select use_stored_receipt($1, $2)', [payment, doc])
    expect((await q('select has_bill, bill_document_id from shared_bill_payment_status where payment_id = $1', [payment])).rows[0]).toEqual({ has_bill: true, bill_document_id: doc })
    await expect(q('select use_stored_receipt($1, $2)', [payment, doc])).rejects.toThrow(/already on another/)
  })
})
