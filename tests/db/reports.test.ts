// M6: report data and the CPA export log.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { as, asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let viewer: string
let alpha: string

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  viewer = await createUser(db)
  alpha = await createEntity(db, owner, 'Alpha Games LLC', { formation_date: '2025-01-15' })
  await db.admin.query(`insert into entity_memberships (user_id, entity_id, role) values ($1, $2, 'viewer')`, [viewer, alpha])
  await asCommit(db, owner, async (q) => {
    const fa = (await q(`insert into financial_accounts (entity_id, ownership, nickname, account_type) values ($1, 'business', 'Checking', 'checking') returning id`, [alpha])).rows[0].id
    const software = (await q(`select id from accounts where entity_id = $1 and account_type = 'expense' order by code limit 1`, [alpha])).rows[0].id
    await q(`select record_manual_expense($1, '2025-12-15', 1000, 'Old', $2, $3, null, 'Vendor', null, null, null, false)`, [fa, alpha, software])
    await q(`select record_manual_expense($1, '2026-03-01', 2550, 'New', $2, $3, null, 'Vendor', null, null, null, false)`, [fa, alpha, software])
  })
})
afterAll(async () => { await db?.close() })

test('account activity splits opening, period and closing, and balances to zero', async () => {
  await as(db, owner, async (q) => {
    const rows = (await q(`select * from account_activity($1, '2026-01-01', '2026-12-31')`, [alpha])).rows
    const exp = rows.find((r) => r.account_type === 'expense' && r.closing_minor !== '0')
    expect(exp).toMatchObject({ opening_minor: '1000', debit_minor: '2550', credit_minor: '0', closing_minor: '3550' })
    const total = rows.reduce((s, r) => s + BigInt(r.closing_minor), 0n)
    expect(total).toBe(0n)
    expect(rows.length).toBeGreaterThan(20) // every account, used or not
  })
})

test('account activity shows nothing to someone outside the business', async () => {
  const stranger = await createUser(db, { portfolioOwner: true })
  const rows = await as(db, stranger, async (q) => (await q(`select * from account_activity($1, '2026-01-01', '2026-12-31')`, [alpha])).rows)
  expect(rows).toHaveLength(0)
})

test('CPA exports are logged by accountants and owners only, and cannot be edited', async () => {
  await as(db, owner, async (q) => {
    await q(`insert into cpa_exports (entity_ids, period_from, period_to, formats, included_ein, file_name)
             values (array[$1::uuid], '2026-01-01', '2026-12-31', array['pdf','xlsx'], true, 'x.zip')`, [alpha])
    expect((await q('select count(*)::int as n from cpa_exports')).rows[0].n).toBe(1)
    await expect(q('update cpa_exports set included_ein = false')).rejects.toThrow(/permission denied/)
  })
  await expect(as(db, viewer, (q) => q(`insert into cpa_exports (entity_ids, period_from, period_to, formats, file_name)
             values (array[$1::uuid], '2026-01-01', '2026-12-31', array['csv'], 'x.zip')`, [alpha]))).rejects.toThrow(/row-level security/)
})

test('every business has travel, meals and marketing categories', async () => {
  await as(db, owner, async (q) => {
    const names = (await q(`select name from accounts where entity_id = $1 and code between '7000' and '7999' order by code`, [alpha])).rows.map((r) => r.name)
    expect(names).toContain('Travel: airfare')
    expect(names).toContain('Meals: with customers or partners')
    expect(names).toContain('Marketing: events, trade shows and conferences')
    expect((await q(`select name from accounts where entity_id = $1 and code = '6800'`, [alpha])).rows[0].name).toBe('Marketing: other advertising')
  })
})
