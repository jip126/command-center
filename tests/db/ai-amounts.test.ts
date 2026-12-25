// OpenAI $20 and Anthropic $200 were recorded the wrong way round (Patrick 2026-12-25).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let alpha: string
let card: string
const sql = readFileSync(join(import.meta.dirname, '../../supabase/migrations/20261225174000_openai_anthropic_amounts.sql'), 'utf8')

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  alpha = await createEntity(db, owner, 'Alpha Games LLC')
  card = await asCommit(db, owner, async (q) =>
    (await q(`insert into financial_accounts (ownership, nickname, account_type) values ('personal', 'My card', 'credit_card') returning id`)).rows[0].id)
})
afterAll(async () => { await db?.close() })

test('swapped amounts are corrected everywhere; anything uncertain is left alone; a second run changes nothing', async () => {
  const ids = await asCommit(db, owner, async (q) => {
    const bill = async (name: string, vendor: string | null, amount: number) => {
      const id = (await q(`insert into shared_bills (name, vendor, category_code, typical_amount_minor, next_due_date, paying_financial_account_id)
                           values ($1, $2, '7430', $3, '2027-03-05', $4) returning id`, [name, vendor, amount, card])).rows[0].id as string
      await q('insert into shared_bill_members (bill_id, entity_id) values ($1, $2)', [id, alpha])
      return id
    }
    const pay = async (b: string, month: string, amount: number, file?: string) => {
      const id = (await q(`select pay_shared_bill($1, $2::date + 4, $3, null, 'due_to_owner', $2::date) as id`, [b, month, amount])).rows[0].id
      if (file) {
        const doc = (await q(`select create_document($1, $2, 'receipt', false, null, null, null) as id`, [alpha, file])).rows[0].id
        await q(`select attach_receipt(d.id, $2) from expense_details d join shared_bill_payments p using (source_transaction_id) where p.id = $1`, [id, doc])
      }
    }
    const openai = await bill('ChatGPT', 'OpenAI', 20000)
    const claude = await bill('Anthropic', null, 2000)
    const internet = await bill('Internet', 'Fiber Co', 20000)
    await pay(openai, '2026-10-01', 20000, 'Bill: ChatGPT October 2026')
    await pay(openai, '2026-11-01', 20000, 'anthropic-invoice.pdf')
    await pay(openai, '2026-12-01', 2150)
    await pay(claude, '2026-11-01', 2000)
    await pay(claude, '2026-12-01', 20000)
    await pay(internet, '2026-12-01', 20000)
    const cat = (await q(`select id from accounts where entity_id = $1 and code = '7430'`, [alpha])).rows[0].id
    await q(`select record_manual_expense($1, '2026-09-05', 2000, 'Claude Max', $2, $3, null, 'Anthropic', 'due_to_owner', null, null, true)`, [card, alpha, cat])
    await q(`insert into subscriptions (entity_id, vendor, amount_minor, billing_frequency) values ($1, 'OpenAI', 20000, 'monthly'), ($1, 'Anthropic', 2000, 'monthly')`, [alpha])
    return { openai, claude, internet }
  })
  const state = async () => ({
    bills: Object.fromEntries((await db.admin.query(`select name, typical_amount_minor::int as a, next_due_date::text as d from shared_bills`)).rows.map((r) => [r.name, [r.a, r.d]])),
    pays: (await db.admin.query(`select b.name || ' ' || to_char(s.period_month, 'MM') as k, s.amount_minor::int as a, s.has_bill as h, s.paid_on::text as d
      from shared_bill_payment_status s join shared_bills b on b.id = s.bill_id where s.voided_at is null order by k`)).rows.map((r) => [r.k, r.a, r.h, r.d]),
    total: (await db.admin.query(`select sum(amount_minor)::int as n from expense_register where not is_voided`)).rows[0].n,
    subs: (await db.admin.query(`select vendor, amount_minor::int as a from subscriptions order by vendor`)).rows.map((r) => [r.vendor, r.a]),
    rows: (await db.admin.query(`select count(*)::int as n from shared_bill_payments`)).rows[0].n,
  })
  const dueBefore = (await state()).bills
  await db.admin.query(sql)
  const after = await state()
  expect(ids.openai).toBeTruthy()
  expect(after.bills).toEqual({ ChatGPT: [2000, dueBefore.ChatGPT[1]], Anthropic: [20000, dueBefore.Anthropic[1]], Internet: [20000, dueBefore.Internet[1]] })
  expect(after.pays).toEqual([
    ['Anthropic 11', 20000, false, '2026-11-05'], ['Anthropic 12', 20000, false, '2026-12-05'],
    ['ChatGPT 10', 2000, true, '2026-10-05'], ['ChatGPT 11', 20000, true, '2026-11-05'], ['ChatGPT 12', 2150, false, '2026-12-05'],
    ['Internet 12', 20000, false, '2026-12-05'],
  ])
  expect(after.subs).toEqual([['Anthropic', 20000], ['OpenAI', 2000]])
  // The one-off Claude expense is $200 now too.
  expect(after.total).toBe(20000 + 20000 + 2000 + 20000 + 2150 + 20000 + 20000)
  await db.admin.query(sql)
  expect(await state()).toEqual(after)
})
