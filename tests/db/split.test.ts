// Splitting one receipt across categories. Every line is for one business (Patrick 2026-12-15).
import { afterAll, beforeAll, expect, test } from 'vitest'
import { as, asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let alpha: string
let beta: string
let alphaCard: string

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  alpha = await createEntity(db, owner, 'Alpha Games LLC')
  beta = await createEntity(db, owner, 'Beta Apps LLC')
  alphaCard = await asCommit(db, owner, async (q) =>
    (await q(`insert into financial_accounts (entity_id, ownership, nickname, account_type) values ($1, 'business', 'Card', 'credit_card') returning id`, [alpha])).rows[0].id)
})
afterAll(async () => { await db?.close() })

const acct = (code: string, entity: string) => `(select id from accounts where entity_id = '${entity}' and code = '${code}')`

test('a receipt split across categories of one business posts each line; voiding one line voids the split', async () => {
  await as(db, owner, async (q) => {
    const lines = (await q(`select json_build_array(
        json_build_object('entity', $1::text, 'expense_account', ${acct('7100', alpha)}, 'amount_minor', '4500'),
        json_build_object('entity', $1::text, 'expense_account', ${acct('7220', alpha)}, 'amount_minor', '2000')) as l`, [alpha])).rows[0].l
    const ids = (await q(`select record_split_expense($1, '2026-12-05', 'Conference trip', $2::jsonb, 'Hotel Bar') as ids`, [alphaCard, JSON.stringify(lines)])).rows[0].ids
    expect(ids).toHaveLength(2)
    const reg = (await q(`select entity_id, account_name, amount_minor::int as a, paid_by from expense_register order by amount_minor desc`)).rows
    expect(reg.map((r) => [r.entity_id === alpha ? 'alpha' : 'beta', r.account_name, r.a, r.paid_by])).toEqual([
      ['alpha', 'Meals: with the team', 4500, 'entity_account'],
      ['alpha', 'Marketing: promotional materials and merchandise', 2000, 'entity_account'],
    ])
    const bal = async (e: string, sub: string) => (await q(`select coalesce(sum(debit_minor - credit_minor), 0)::int as b from ledger_lines where entity_id = $1 and subtype = $2`, [e, sub])).rows[0].b
    expect(await bal(alpha, 'credit_card')).toBe(-6500)
    await q(`select void_expense($1)`, [ids[1]])
    expect((await q(`select count(*)::int as n from expense_details where status = 'posted'`)).rows[0].n).toBe(0)
    expect(await bal(alpha, 'credit_card')).toBe(0)
  })
})

test('lines must add up exactly', async () => {
  await as(db, owner, async (q) => {
    const t = (await q(`insert into source_transactions (financial_account_id, source, transaction_date, amount_minor, description, fingerprint)
                        values ($1, 'manual', '2026-12-06', -1000, 'x', 'fp-x') returning id`, [alphaCard])).rows[0].id
    const lines = JSON.stringify([{ entity: alpha, expense_account: null, amount_minor: '600' }, { entity: alpha, expense_account: null, amount_minor: '300' }])
    await expect(q(`select post_split_expense($1, $2::jsonb)`, [t, lines])).rejects.toThrow(/add up to 900/)
  })
})

test('the regular single expense still works and blocks double posting', async () => {
  await as(db, owner, async (q) => {
    const d = (await q(`select record_manual_expense($1, '2026-12-07', 1999, 'Ads', $2, ${acct('7200', alpha)}, null, 'Ads Co', null, null, null, false) as id`, [alphaCard, alpha])).rows[0].id
    const t = (await q('select source_transaction_id from expense_details where id = $1', [d])).rows[0].source_transaction_id
    await expect(q(`select post_expense($1, $2, ${acct('7200', alpha)})`, [t, alpha])).rejects.toThrow(/already posted/)
  })
})

test('an expense cannot be split across businesses', async () => {
  await as(db, owner, async (q) => {
    const card = (await q(`insert into financial_accounts (ownership, nickname, account_type) values ('personal', 'My card', 'credit_card') returning id`)).rows[0].id
    const lines = [
      { entity: alpha, expense_account: (await q(`select id from accounts where entity_id = $1 and code = '7100'`, [alpha])).rows[0].id, amount_minor: '1667' },
      { entity: beta, expense_account: (await q(`select id from accounts where entity_id = $1 and code = '7100'`, [beta])).rows[0].id, amount_minor: '1666' },
    ]
    await expect(q(`select record_split_expense($1, '2026-12-09', 'Software for all', $2::jsonb, 'Vendor', 'due_to_owner')`, [card, JSON.stringify(lines)]))
      .rejects.toThrow(/belongs to one business/)
  })
})
