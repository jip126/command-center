// Editing a logged expense: reverse and post again; bank rows keep the bank's values.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { as, asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let alpha: string
let beta: string
let card: string
let card2: string

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  alpha = await createEntity(db, owner, 'Alpha Games LLC')
  beta = await createEntity(db, owner, 'Beta Apps LLC')
  card = await asCommit(db, owner, async (q) =>
    (await q(`insert into financial_accounts (entity_id, ownership, nickname, account_type) values ($1, 'business', 'Card', 'credit_card') returning id`, [alpha])).rows[0].id)
  card2 = await asCommit(db, owner, async (q) =>
    (await q(`insert into financial_accounts (entity_id, ownership, nickname, account_type) values ($1, 'business', 'Card 2', 'credit_card') returning id`, [alpha])).rows[0].id)
})
afterAll(async () => { await db?.close() })

const acct = (code: string, entity: string) => `(select id from accounts where entity_id = '${entity}' and code = '${code}')`
const posted = async (q: (s: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>, e: string) =>
  (await q(`select account_code, entry_date::text as d, coalesce(sum(amount_minor), 0)::int as a from expense_register where entity_id = $1 group by 1, 2 having sum(amount_minor) <> 0`, [e])).rows

test('a manual expense can change date, amount, account, category and business; its receipt stays', async () => {
  await as(db, owner, async (q) => {
    const d = (await q(`select record_manual_expense($1, '2026-12-07', 1999, 'Ads', $2, ${acct('7200', alpha)}, null, 'Ads Co', null, null, null, false) as id`, [card, alpha])).rows[0].id
    const doc = (await q(`select create_document($1, 'Receipt', 'receipt', false, null, null, null) as id`, [alpha])).rows[0].id
    await q(`select attach_receipt($1, $2)`, [d, doc])
    const n = (await q(`select edit_expense($1, $2, ${acct('7100', alpha)}, null, 'Ads Inc', null, 'fixed', '2026-12-08', 2500, $3, 'Ads') as id`, [d, alpha, card2])).rows[0].id
    expect(await posted(q, alpha)).toEqual([{ account_code: '7100', d: '2026-12-08', a: 2500 }])
    const x = (await q(`select receipt_document_id, notes, vendor from expense_details where id = $1`, [n])).rows[0]
    expect(x).toEqual({ receipt_document_id: doc, notes: 'fixed', vendor: 'Ads Inc' })
    expect((await q(`select financial_account_id from source_transactions s join expense_details e on e.source_transaction_id = s.id where e.id = $1`, [n])).rows[0].financial_account_id).toBe(card2)
    // Move it to another business: Alpha's card paid, so it becomes intercompany.
    await q(`select edit_expense($1, $2, ${acct('7100', beta)}, null, 'Ads Inc')`, [n, beta])
    expect(await posted(q, alpha)).toEqual([])
    expect(await posted(q, beta)).toEqual([{ account_code: '7100', d: '2026-12-08', a: 2500 }])
  })
})

test('bank rows keep their amount; split lines change amounts only through Split', async () => {
  await as(db, owner, async (q) => {
    const t = (await q(`insert into source_transactions (financial_account_id, source, transaction_date, amount_minor, description, fingerprint)
                        values ($1, 'csv', '2026-12-06', -1000, 'Bank thing', 'fp-bank') returning id`, [card])).rows[0].id
    const d = (await q(`select post_expense($1, $2, ${acct('7200', alpha)}) as id`, [t, alpha])).rows[0].id
    await q('savepoint s')
    await expect(q(`select edit_expense($1, $2, ${acct('7200', alpha)}, null, null, null, null, null, 2000)`, [d, alpha])).rejects.toThrow(/bank file/)
    await q('rollback to savepoint s')
    await q(`select edit_expense($1, $2, ${acct('7110', alpha)}, null, 'Vendor')`, [d, alpha])
    const fixed = (await q(`select json_build_array(
        json_build_object('entity', $1::text, 'expense_account', ${acct('7100', alpha)}, 'amount_minor', '600'),
        json_build_object('entity', $1::text, 'expense_account', ${acct('7120', alpha)}, 'amount_minor', '400')) as l`, [alpha])).rows[0].l
    const ids = (await q(`select record_split_expense($1, '2026-12-05', 'Dinner', $2::jsonb, 'Bar') as ids`, [card, JSON.stringify(fixed)])).rows[0].ids
    await q('savepoint s2')
    await expect(q(`select edit_expense($1, $2, ${acct('7100', alpha)}, null, 'Bar', null, null, null, 700)`, [ids[0], alpha])).rejects.toThrow(/Split/)
    await q('rollback to savepoint s2')
    await q(`select edit_expense($1, $2, ${acct('7110', alpha)}, null, 'Bar')`, [ids[0], alpha])
    expect((await q(`select coalesce(sum(amount_minor),0)::int as a from expense_register where entity_id = $1 and account_code = '7110' and entry_date = '2026-12-05'`, [alpha])).rows[0].a).toBe(600)
  })
})

test('a one-business expense can become shared, and a shared one can go back to one business', async () => {
  await as(db, owner, async (q) => {
    const d = (await q(`select record_manual_expense($1, '2026-12-09', 3000, 'Internet', $2, ${acct('7200', alpha)}, null, 'ISP', null, null, null, false) as id`, [card, alpha])).rows[0].id
    const doc = (await q(`select create_document($1, 'Bill', 'receipt', false, null, null, null) as id`, [alpha])).rows[0].id
    await q(`select attach_receipt($1, $2)`, [d, doc])
    const lines = (await q(`select json_build_array(
        json_build_object('entity', $1::text, 'expense_account', ${acct('7200', alpha)}, 'amount_minor', '1500'),
        json_build_object('entity', $2::text, 'expense_account', ${acct('7200', beta)}, 'amount_minor', '1500')) as l`, [alpha, beta])).rows[0].l
    const ids = (await q(`select reshare_expense($1, $2::jsonb, 'ISP') as ids`, [d, JSON.stringify(lines)])).rows[0].ids
    expect(ids).toHaveLength(2)
    const sum = async (e: string) => (await q(`select coalesce(sum(amount_minor), 0)::int as a from expense_register where entity_id = $1 and entry_date = '2026-12-09'`, [e])).rows[0].a
    expect([await sum(alpha), await sum(beta)]).toEqual([1500, 1500])
    expect((await q(`select receipt_document_id from expense_details where id = $1`, [ids[0]])).rows[0].receipt_document_id).toBe(doc)
    // Uneven shares are refused.
    await q('savepoint s')
    const bad = JSON.stringify([{ ...lines[0], amount_minor: '1000' }, lines[1]])
    await expect(q(`select reshare_expense($1, $2::jsonb)`, [ids[0], bad])).rejects.toThrow(/add up to 25.00/)
    await q('rollback to savepoint s')
    // Back to Beta alone, with a new amount.
    await q(`select reshare_expense($1, $2::jsonb, 'ISP', null, null, null, 3200)`, [ids[1], JSON.stringify([lines[1]])])
    expect([await sum(alpha), await sum(beta)]).toEqual([0, 3200])
  })
})
