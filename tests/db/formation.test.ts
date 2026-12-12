// Expenses go only to businesses that existed (were formed) on the expense date.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { as, asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let alpha: string // formed 2026-01-15
let beta: string // formed 2026-08-01
let idea: string // not formed
let card: string

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  alpha = await createEntity(db, owner, 'Alpha Games LLC')
  beta = await createEntity(db, owner, 'Beta Apps LLC', { formation_date: '2026-08-01' })
  idea = await createEntity(db, owner, 'Someday Idea', { formation_status: 'not_formed', entity_type: null, jurisdiction: null, formation_date: null })
  // The harness fills a formation date when given none; this one isn't formed yet.
  await db.admin.query('update legal_entities set formation_date = null where id = $1', [idea])
  card = await asCommit(db, owner, async (q) =>
    (await q(`insert into financial_accounts (entity_id, ownership, nickname, account_type) values ($1, 'business', 'Card', 'credit_card') returning id`, [alpha])).rows[0].id)
})
afterAll(async () => { await db?.close() })

const acct = (code: string, entity: string) => `(select id from accounts where entity_id = '${entity}' and code = '${code}')`
type Q = (s: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>
// A statement expected to fail, without aborting the surrounding transaction.
const fails = async (q: Q, sql: string, params: unknown[] = []) => {
  await q('savepoint f')
  try { await q(sql, params) } catch (e) { await q('rollback to savepoint f'); throw e }
  await q('release savepoint f')
}
const posted = async (q: Q) => (await q(`select l.entity_id, sum(l.amount_minor)::int as a from expense_register l
    where not l.is_voided group by l.entity_id order by 2 desc`)).rows.map((r) => [r.entity_id, r.a])

test('a business cannot take an expense dated before it was formed, or before it has a formation date', async () => {
  await as(db, owner, async (q) => {
    await expect(fails(q, `select record_manual_expense($1, '2026-07-10', 1000, 'Hosting', $2, ${acct('7220', beta)}, null, 'Host', null, null, null, false)`, [card, beta]))
      .rejects.toThrow(/Beta Apps LLC was formed on Aug 1, 2026, so it can't take an expense dated Jul 10, 2026/)
    await expect(fails(q, `select record_manual_expense($1, '2026-07-10', 1000, 'Hosting', $2, ${acct('7220', idea)}, null, 'Host', null, null, null, false)`, [card, idea]))
      .rejects.toThrow(/Someday Idea has no formation date yet/)
    // On or after the formation date is fine.
    await q(`select record_manual_expense($1, '2026-08-01', 1000, 'Hosting', $2, ${acct('7220', beta)}, null, 'Host', null, null, null, false)`, [card, beta])
    // A split with a line for a business not yet formed is refused as a whole.
    const ls = (await q(`select jsonb_build_array(
        jsonb_build_object('entity', $1::text, 'expense_account', ${acct('7220', alpha)}, 'amount_minor', '500'),
        jsonb_build_object('entity', $2::text, 'expense_account', ${acct('7220', beta)}, 'amount_minor', '500')) as l`, [alpha, beta])).rows[0].l
    await expect(fails(q, `select record_split_expense($1, '2026-07-10', 'Shared', $2::jsonb)`, [card, JSON.stringify(ls)])).rejects.toThrow(/Beta Apps LLC was formed/)
  })
})

test('a CODB bill is split only among its businesses that existed on the date paid', async () => {
  await as(db, owner, async (q) => {
    const bill = (await q(`insert into shared_bills (name, category_code, paying_financial_account_id) values ('Rent', '7400', $1) returning id`, [card])).rows[0].id
    for (const e of [alpha, beta, idea]) await q('insert into shared_bill_members (bill_id, entity_id) values ($1, $2)', [bill, e])
    await q(`select pay_shared_bill($1, '2026-07-01', 90000)`, [bill])
    expect(await posted(q)).toEqual([[alpha, 90000]])
    await q(`select pay_shared_bill($1, '2026-08-01', 90000)`, [bill])
    expect(await posted(q)).toEqual([[alpha, 135000], [beta, 45000]])
  })
})

test('a CODB bill none of whose businesses existed yet goes to the businesses that did', async () => {
  await as(db, owner, async (q) => {
    const bill = (await q(`insert into shared_bills (name, category_code, paying_financial_account_id) values ('Phone', '7410', $1) returning id`, [card])).rows[0].id
    for (const e of [beta, idea]) await q('insert into shared_bill_members (bill_id, entity_id) values ($1, $2)', [bill, e])
    await q(`select pay_shared_bill($1, '2026-07-01', 5000)`, [bill])
    expect(await posted(q)).toEqual([[alpha, 5000]])
    // Before any business was formed, the first business formed takes it.
    await q(`select pay_shared_bill($1, '2025-07-01', 5000)`, [bill])
    expect(await posted(q)).toEqual([[alpha, 10000]])
  })
})

test('a card purchase routed as shared splits among the businesses that existed on the purchase date', async () => {
  await as(db, owner, async (q) => {
    const july = (await q(`select add_card_purchase($1, '2026-07-08', 1000, 'ADOBE', 'Adobe') as id`, [card])).rows[0].id
    const sept = (await q(`select add_card_purchase($1, '2026-09-08', 1000, 'ADOBE', 'Adobe') as id`, [card])).rows[0].id
    expect((await q(`select route_card_purchase($1, 'shared', '7430', 'Adobe') as ids`, [july])).rows[0].ids).toHaveLength(1)
    expect((await q(`select route_card_purchase($1, 'shared', '7430', 'Adobe') as ids`, [sept])).rows[0].ids).toHaveLength(2)
    // A hand-picked list that includes a business not formed yet is refused.
    const again = (await q(`select add_card_purchase($1, '2026-07-09', 1000, 'ADOBE', 'Adobe') as id`, [card])).rows[0].id
    await expect(fails(q, `select route_card_purchase($1, 'shared', '7430', 'Adobe', $2::uuid[])`, [again, [alpha, beta]])).rejects.toThrow(/Beta Apps LLC was formed/)
  })
})

test('realigning moves shares off businesses that did not exist yet and flags one-business costs', async () => {
  await as(db, owner, async (q) => {
    // Logged while Beta's formation date said Jan, then corrected to Aug.
    await q(`update legal_entities set formation_date = '2026-01-01' where id = $1`, [beta])
    const ls = (await q(`select jsonb_build_array(
        jsonb_build_object('entity', $1::text, 'expense_account', ${acct('7220', alpha)}, 'amount_minor', '600'),
        jsonb_build_object('entity', $2::text, 'expense_account', ${acct('7220', beta)}, 'amount_minor', '401')) as l`, [alpha, beta])).rows[0].l
    const split = (await q(`select record_split_expense($1, '2026-07-10', 'Shared', $2::jsonb) as ids`, [card, JSON.stringify(ls)])).rows[0].ids as string[]
    const solo = (await q(`select record_manual_expense($1, '2026-07-11', 700, 'Beta domain', $2, ${acct('7220', beta)}, null, 'Registrar', null, null, null, false) as id`, [card, beta])).rows[0].id
    await q(`update legal_entities set formation_date = '2026-08-01' where id = $1`, [beta])

    expect((await q(`select count(*)::int as n from expenses_before_formation`)).rows[0].n).toBe(2)
    expect((await q(`select realign_expenses() as r`)).rows[0].r).toEqual({ fixed: 1, needs_review: 1 })

    const txn = (await q(`select source_transaction_id from expense_details where id = $1`, [split[0]])).rows[0].source_transaction_id
    const now = (await q(`select entity_id, amount_minor::int as a, status from expense_details where source_transaction_id = $1 and status = 'posted'`, [txn])).rows
    expect(now).toEqual([{ entity_id: alpha, a: null, status: 'posted' }])
    // Reversal pairs are marked voided, so they stay hidden; the books net to Alpha alone.
    const net = (await q(`select entity_id, sum(amount_minor)::int as a from expense_register where entry_date = '2026-07-10' group by entity_id order by 1`)).rows
    expect(net.find((r) => r.entity_id === beta)?.a ?? 0).toBe(0)
    expect(net.find((r) => r.entity_id === alpha)?.a).toBe(1001)
    // The one-business cost waits for a person.
    expect((await q(`select expense_detail_id from expenses_before_formation`)).rows.map((r) => r.expense_detail_id)).toEqual([solo])
  })
})

test('a shared cost where none of its businesses existed goes evenly to those that did', async () => {
  await as(db, owner, async (q) => {
    await q(`update legal_entities set formation_date = '2026-01-01' where id in ($1, $2)`, [beta, idea])
    const ls = (await q(`select jsonb_build_array(
        jsonb_build_object('entity', $1::text, 'expense_account', ${acct('7220', beta)}, 'amount_minor', '500'),
        jsonb_build_object('entity', $2::text, 'expense_account', ${acct('7220', idea)}, 'amount_minor', '500')) as l`, [beta, idea])).rows[0].l
    await q(`select record_split_expense($1, '2026-07-12', 'Shared', $2::jsonb)`, [card, JSON.stringify(ls)])
    await q(`update legal_entities set formation_date = '2026-08-01' where id = $1`, [beta])
    await q(`update legal_entities set formation_date = null where id = $1`, [idea])
    expect((await q(`select realign_expenses() as r`)).rows[0].r).toEqual({ fixed: 1, needs_review: 0 })
    const net = (await q(`select entity_id, sum(amount_minor)::int as a from expense_register where entry_date = '2026-07-12' group by entity_id having sum(amount_minor) <> 0`)).rows
    expect(net).toEqual([{ entity_id: alpha, a: 1000 }])
  })
})

test('a CODB bill counts by the month it covers, not the date paid', async () => {
  await as(db, owner, async (q) => {
    const bill = (await q(`insert into shared_bills (name, category_code, paying_financial_account_id) values ('Internet', '7420', $1) returning id`, [card])).rows[0].id
    for (const e of [alpha, beta]) await q('insert into shared_bill_members (bill_id, entity_id) values ($1, $2)', [bill, e])
    // August's bill paid early, on Jul 20: Beta (formed Aug 1) shares it.
    await q(`select pay_shared_bill($1, '2026-07-20', 1000, null, null, '2026-08-01')`, [bill])
    expect(new Map(await posted(q))).toEqual(new Map([[alpha, 500], [beta, 500]]))
    // July's bill paid late, on Aug 5: Beta doesn't.
    await q(`select pay_shared_bill($1, '2026-08-05', 1000, null, null, '2026-07-01')`, [bill])
    expect(await posted(q)).toEqual([[alpha, 1500], [beta, 500]])
    expect((await q(`select count(*)::int as n from expenses_before_formation`)).rows[0].n).toBe(0)
  })
})

test('realigning re-splits CODB bills by their month, adding a business formed during it', async () => {
  await as(db, owner, async (q) => {
    const bill = (await q(`insert into shared_bills (name, category_code, paying_financial_account_id) values ('Power', '7440', $1) returning id`, [card])).rows[0].id
    for (const e of [alpha, beta]) await q('insert into shared_bill_members (bill_id, entity_id) values ($1, $2)', [bill, e])
    // Logged while Beta had no formation date: Alpha alone.
    await q(`update legal_entities set formation_date = null where id = $1`, [beta])
    await q(`select pay_shared_bill($1, '2026-09-03', 1000, null, null, '2026-08-01')`, [bill])
    expect(await posted(q)).toEqual([[alpha, 1000]])
    // Beta's formation date is entered: Aug 10, during the month the bill covers.
    await q(`update legal_entities set formation_date = '2026-08-10' where id = $1`, [beta])
    expect((await q(`select realign_expenses() as r`)).rows[0].r).toEqual({ fixed: 1, needs_review: 0 })
    expect(new Map(await posted(q))).toEqual(new Map([[alpha, 500], [beta, 500]]))
    // The payment still points at its expense lines.
    expect((await q(`select count(*)::int as n from shared_bill_payments p join expense_details d
      on d.source_transaction_id = p.source_transaction_id and d.status = 'posted' where p.bill_id = $1`, [bill])).rows[0].n).toBe(2)
    // Nothing else to do the second time.
    expect((await q(`select realign_expenses() as r`)).rows[0].r).toEqual({ fixed: 0, needs_review: 0 })
    // Moved later than the month: Beta comes off again.
    await q(`update legal_entities set formation_date = '2026-09-01' where id = $1`, [beta])
    expect((await q(`select count(*)::int as n from expenses_before_formation`)).rows[0].n).toBe(1)
    expect((await q(`select realign_expenses() as r`)).rows[0].r).toEqual({ fixed: 1, needs_review: 0 })
    expect(await posted(q)).toEqual([[alpha, 1000]])
  })
})

test('a cost from before any business existed goes to the first business formed', async () => {
  await as(db, owner, async (q) => {
    // Alpha (formed Jan 15, 2026) is the first business; nothing existed in 2025.
    await q(`select record_manual_expense($1, '2025-06-01', 900, 'Logo', $2, ${acct('7220', alpha)}, null, 'Designer', null, null, null, false)`, [card, alpha])
    await expect(fails(q, `select record_manual_expense($1, '2025-06-01', 900, 'Logo', $2, ${acct('7220', beta)}, null, 'Designer', null, null, null, false)`, [card, beta]))
      .rejects.toThrow(/Beta Apps LLC was formed/)
    // Logged to Beta back when its date said 2025, then corrected: it moves to Alpha.
    await q(`update legal_entities set formation_date = '2025-01-01' where id = $1`, [beta])
    await q(`select record_manual_expense($1, '2025-06-02', 700, 'Domain', $2, ${acct('7220', beta)}, null, 'Registrar', null, null, null, false)`, [card, beta])
    await q(`update legal_entities set formation_date = '2026-08-01' where id = $1`, [beta])
    expect((await q(`select realign_expenses() as r`)).rows[0].r).toEqual({ fixed: 1, needs_review: 0 })
    expect(await posted(q)).toEqual([[alpha, 1600]])
  })
})
