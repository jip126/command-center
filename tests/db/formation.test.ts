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
// An expense logged across several businesses before that was stopped (2026-12-15).
const legacySplit = async (q: Q, date: string, lines: [string, string, number][]) => {
  const total = lines.reduce((a, l) => a + l[2], 0)
  const t = (await q(`insert into source_transactions (financial_account_id, source, transaction_date, amount_minor, description, fingerprint, review_status)
                      values ($1, 'manual', $2, $3, 'Shared', 'fp-' || gen_random_uuid(), 'reviewed') returning id`, [card, date, -total])).rows[0].id as string
  await q('reset role')
  await q(`select set_config('cc.allow_early', 'on', true)`)
  for (const [i, [e, code, amt]] of lines.entries()) {
    await q(`select private.post_expense_part($1, $2, ${acct(code, e)}, null, 'Vendor', null, null, null, false, $3, $4::smallint)`, [t, e, amt, i + 1])
  }
  await q(`select set_config('cc.allow_early', '', true)`)
  await q('set local role authenticated')
  return t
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
  })
})

test('a CODB payment goes to the item\'s business if it existed, else to one that did', async () => {
  await as(db, owner, async (q) => {
    const bill = (await q(`insert into shared_bills (name, category_code, paying_financial_account_id) values ('Rent', '7400', $1) returning id`, [card])).rows[0].id
    await q('insert into shared_bill_members (bill_id, entity_id) values ($1, $2)', [bill, beta])
    await q(`select pay_shared_bill($1, '2026-07-01', 90000)`, [bill])
    expect(await posted(q)).toEqual([[alpha, 90000]])
    await q(`select pay_shared_bill($1, '2026-08-01', 90000)`, [bill])
    expect(new Map(await posted(q))).toEqual(new Map([[alpha, 90000], [beta, 90000]]))
    // Picking a business that wasn't formed yet is refused.
    await expect(fails(q, `select pay_shared_bill($1, '2026-07-02', 100, null, null, null, $2)`, [bill, beta])).rejects.toThrow(/Beta Apps LLC was formed/)
    // Before any business was formed, the first business formed takes it.
    await q(`select pay_shared_bill($1, '2025-07-01', 5000)`, [bill])
    expect(new Map(await posted(q))).toEqual(new Map([[alpha, 95000], [beta, 90000]]))
  })
})

test('a card purchase goes only to a business that existed on the purchase date', async () => {
  await as(db, owner, async (q) => {
    const july = (await q(`select add_card_purchase($1, '2026-07-08', 1000, 'ADOBE', 'Adobe') as id`, [card])).rows[0].id
    await expect(fails(q, `select route_card_purchase($1, $2, '7430', 'Adobe')`, [july, beta])).rejects.toThrow(/Beta Apps LLC was formed/)
    expect((await q(`select route_card_purchase($1, $2, '7430', 'Adobe') as ids`, [july, alpha])).rows[0].ids).toHaveLength(1)
  })
})

test('realigning moves shares off businesses that did not exist yet and flags one-business costs', async () => {
  await as(db, owner, async (q) => {
    // Logged while Beta's formation date said Jan, then corrected to Aug.
    await q(`update legal_entities set formation_date = '2026-01-01' where id = $1`, [beta])
    const txn = await legacySplit(q, '2026-07-10', [[alpha, '7220', 600], [beta, '7220', 401]])
    const solo = (await q(`select record_manual_expense($1, '2026-07-11', 700, 'Beta domain', $2, ${acct('7220', beta)}, null, 'Registrar', null, null, null, false) as id`, [card, beta])).rows[0].id
    await q(`update legal_entities set formation_date = '2026-08-01' where id = $1`, [beta])

    expect((await q(`select count(*)::int as n from expenses_before_formation`)).rows[0].n).toBe(2)
    expect((await q(`select realign_expenses() as r`)).rows[0].r).toEqual({ fixed: 1, needs_review: 1 })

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

test('a shared cost where none of its businesses existed goes to one that did', async () => {
  await as(db, owner, async (q) => {
    await q(`update legal_entities set formation_date = '2026-01-01' where id in ($1, $2)`, [beta, idea])
    await legacySplit(q, '2026-07-12', [[beta, '7220', 500], [idea, '7220', 500]])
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
    await q('insert into shared_bill_members (bill_id, entity_id) values ($1, $2)', [bill, beta])
    // August's bill paid early, on Jul 20: Beta (formed Aug 1) takes it.
    await q(`select pay_shared_bill($1, '2026-07-20', 1000, null, null, '2026-08-01')`, [bill])
    expect(await posted(q)).toEqual([[beta, 1000]])
    // July's bill paid late, on Aug 5: Beta can't, so a business formed by then does.
    await q(`select pay_shared_bill($1, '2026-08-05', 1000, null, null, '2026-07-01')`, [bill])
    expect(new Map(await posted(q))).toEqual(new Map([[alpha, 1000], [beta, 1000]]))
    expect((await q(`select count(*)::int as n from expenses_before_formation`)).rows[0].n).toBe(0)
  })
})

test('an expense logged across several businesses moves whole to one of them; a CODB payment too', async () => {
  await as(db, owner, async (q) => {
    const txn = await legacySplit(q, '2026-09-10', [[alpha, '7220', 600], [beta, '7220', 400], [alpha, '7100', 50]])
    const bill = (await q(`insert into shared_bills (name, category_code, paying_financial_account_id) values ('Power', '7440', $1) returning id`, [card])).rows[0].id
    const codb = await legacySplit(q, '2026-09-03', [[alpha, '7440', 500], [beta, '7440', 500]])
    await q(`insert into shared_bill_payments (bill_id, paid_on, amount_minor, source_transaction_id, period_month) values ($1, '2026-09-03', 1000, $2, '2026-09-01')`, [bill, codb])
    expect((await q(`select realign_expenses() as r`)).rows[0].r).toEqual({ fixed: 2, needs_review: 0 })
    const lines = (await q(`select entity_id, (select code from accounts a where a.id = d.expense_account_id) as code, coalesce(amount_minor, 1050)::int as a
                            from expense_details d where source_transaction_id = $1 and status = 'posted' order by code`, [txn])).rows
    expect(new Set(lines.map((l) => l.entity_id)).size).toBe(1)
    expect([alpha, beta]).toContain(lines[0].entity_id)
    expect(lines.map((l) => [l.code, l.a])).toEqual([['7100', 50], ['7220', 1000]])
    const pay = (await q(`select entity_id from shared_bill_payment_status where bill_id = $1`, [bill])).rows
    expect([alpha, beta]).toContain(pay[0].entity_id)
    expect((await q(`select count(*)::int as n from expense_details where source_transaction_id = $1 and status = 'posted'`, [codb])).rows[0].n).toBe(1)
    // Nothing else to do the second time.
    expect((await q(`select realign_expenses() as r`)).rows[0].r).toEqual({ fixed: 0, needs_review: 0 })
  })
})

test('moving an expense whose lines carry receipts filed under the other business works', async () => {
  await as(db, owner, async (q) => {
    const txn = await legacySplit(q, '2026-09-11', [[alpha, '7220', 600], [beta, '7220', 400]])
    const docA = (await q(`select create_document($1, 'Receipt: a', 'receipt', false, null, null, null) as id`, [alpha])).rows[0].id
    const docB = (await q(`select create_document($1, 'Receipt: b', 'receipt', false, null, null, null) as id`, [beta])).rows[0].id
    // Each line points at the other business's copy (older edits copied receipts across lines).
    await q('reset role')
    await q(`update expense_details set receipt_document_id = case when entity_id = $2 then $4::uuid else $3::uuid end
              where source_transaction_id = $1`, [txn, alpha, docA, docB])
    await q('set local role authenticated')
    expect((await q(`select realign_expenses() as r`)).rows[0].r).toEqual({ fixed: 1, needs_review: 0 })
    const now = (await q(`select entity_id, receipt_document_id from expense_details where source_transaction_id = $1 and status = 'posted'`, [txn])).rows
    expect(now).toHaveLength(1)
    expect(now[0].receipt_document_id).not.toBeNull()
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
