// Cash Flow: money in versus money out, without double counting.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { as, asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let alpha: string
let checking: string
let savings: string

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  alpha = await createEntity(db, owner, 'Alpha Games LLC')
  ;[checking, savings] = await asCommit(db, owner, async (q) => [
    (await q(`insert into financial_accounts (entity_id, ownership, nickname, account_type) values ($1, 'business', 'Checking', 'checking') returning id`, [alpha])).rows[0].id,
    (await q(`insert into financial_accounts (entity_id, ownership, nickname, account_type) values ($1, 'business', 'Savings', 'savings') returning id`, [alpha])).rows[0].id,
  ])
})
afterAll(async () => { await db?.close() })

test('deposits are money in; logged expenses and uncategorized withdrawals are money out; transfers and duplicates are not counted', async () => {
  await as(db, owner, async (q) => {
    const txn = async (acct: string, date: string, amount: number, desc: string, extra = '') =>
      (await q(`insert into source_transactions (financial_account_id, source, transaction_date, amount_minor, description, fingerprint${extra ? ', kind, review_status' : ''})
                values ($1, 'csv', $2::date, $3::bigint, $4::text, md5($4 || $2::text || $3::text)${extra ? `, ${extra}` : ''}) returning id`, [acct, date, amount, desc])).rows[0].id
    await txn(checking, '2026-12-01', 120000, 'App store payout')
    await txn(checking, '2026-12-02', 50000, 'Owner deposit', `'owner_contribution', 'reviewed'`)
    const out = await txn(checking, '2026-12-03', -30000, 'To savings')
    const into = await txn(savings, '2026-12-03', 30000, 'From checking')
    await q('select post_transfer($1, $2)', [out, into])
    await txn(checking, '2026-12-04', -999, 'Bank fee test', `null, 'ignored'`)
    const tools = (await q(`select id from accounts where entity_id = $1 and code = '6200'`, [alpha])).rows[0]?.id
      ?? (await q(`select id from accounts where entity_id = $1 and account_type = 'expense' order by code limit 1`, [alpha])).rows[0].id
    await q(`select record_manual_expense($1, '2026-12-05', 2500, 'Domain renewal', $2, $3)`, [checking, alpha, tools])
    await txn(checking, '2026-12-07', -2500, 'NAMECHEAP*DOMAIN')
    await txn(checking, '2026-12-08', -4000, 'Unknown charge')

    const rows = (await q(`select direction, status, amount_minor::int as a, label from cash_flow_items where entity_id = $1 order by item_date`, [alpha])).rows
    expect(rows.map((r) => [r.direction, r.status, r.a])).toEqual([
      ['in', 'unreviewed', 120000],
      ['out', 'counted', 2500],
      ['out', 'possible_duplicate', 2500],
      ['out', 'unreviewed', 4000],
    ])

    const monthly = (await q(`select month, in_minor::int as i, out_minor::int as o from cash_flow_monthly where entity_id = $1`, [alpha])).rows
    expect(monthly).toEqual([{ month: '2026-12', i: 120000, o: 6500 }])
  })
})
