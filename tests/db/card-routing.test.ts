// One shared business card: purchases routed as shared (even split) or to one business.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { as, asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let holdco: string
let alpha: string
let beta: string
let card: string

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  alpha = await createEntity(db, owner, 'Alpha Games LLC')
  beta = await createEntity(db, owner, 'Beta Apps LLC')
  holdco = await createEntity(db, owner, 'Consigliere, LLC')
  card = await asCommit(db, owner, async (q) =>
    (await q(`insert into financial_accounts (entity_id, ownership, nickname, account_type, mask) values ($1, 'business', 'Shared card', 'credit_card', '1234') returning id`, [holdco])).rows[0].id)
})
afterAll(async () => { await db?.close() })

test('one card completes the credit card step for every business, including ones added later', async () => {
  await asCommit(db, owner, async (q) => {
    const rows = (await q(`select entity_id, status, title from tasks where template_code = 'business_credit_card'`)).rows
    expect(rows).toHaveLength(3)
    expect(rows.every((r) => r.status === 'done')).toBe(true)
    expect(rows[0].title).toBe('Set up the shared business credit card')
  })
  const gamma = await createEntity(db, owner, 'Gamma Labs LLC')
  await as(db, owner, async (q) => {
    expect((await q(`select status from tasks where entity_id = $1 and template_code = 'business_credit_card'`, [gamma])).rows[0].status).toBe('done')
    await q(`update legal_entities set stage = 'closed' where id = $1`, [gamma])
  })
})

test('a shared purchase splits evenly across active businesses; the card business is owed the rest', async () => {
  await as(db, owner, async (q) => {
    await q(`update legal_entities set stage = 'closed' where legal_name = 'Gamma Labs LLC'`)
    const t = (await q(`select add_card_purchase($1, '2026-12-08', 1000, 'ADOBE *CREATIVE', 'Adobe') as id`, [card])).rows[0].id
    const inbox = (await q(`select id, review_status, card_mask from card_purchases`)).rows
    expect(inbox).toEqual([{ id: t, review_status: 'unreviewed', card_mask: '1234' }])
    const ids = (await q(`select route_card_purchase($1, 'shared', '6300', 'Adobe') as ids`, [t])).rows[0].ids
    expect(ids).toHaveLength(3)
    const reg = (await q(`select l.legal_name, r.amount_minor::int as a, r.paid_by from expense_register r join legal_entities l on l.id = r.entity_id
                           where r.source_transaction_id = $1 order by l.legal_name`, [t])).rows
    expect(reg.map((r) => [r.legal_name, r.a, r.paid_by])).toEqual([
      ['Alpha Games LLC', 334, 'other_entity'], ['Beta Apps LLC', 333, 'other_entity'], ['Consigliere, LLC', 333, 'entity_account'],
    ])
    const bal = async (e: string, sub: string) => (await q(`select coalesce(sum(debit_minor - credit_minor), 0)::int as b from ledger_lines where entity_id = $1 and subtype = $2`, [e, sub])).rows[0].b
    expect(await bal(holdco, 'credit_card')).toBe(-1000)
    expect(await bal(holdco, 'intercompany_receivable')).toBe(667)
    expect((await q(`select routed_to, review_status from card_purchases where id = $1`, [t])).rows[0]).toEqual({ routed_to: 'shared', review_status: 'reviewed' })
    await expect(q(`select route_card_purchase($1, 'shared', '6300')`, [t])).rejects.toThrow(/already been routed/)
  })
})

test('a purchase routed to one business posts there, and the next one from the same vendor suggests the category', async () => {
  await as(db, owner, async (q) => {
    const t = (await q(`select add_card_purchase($1, '2026-12-09', 2599, 'STEAM GAMES', 'Steam') as id`, [card])).rows[0].id
    await q(`select route_card_purchase($1, $2, '6500', 'Steam')`, [t, alpha])
    const reg = (await q(`select entity_id, amount_minor::int as a, paid_by from expense_register where source_transaction_id = $1`, [t])).rows
    expect(reg).toEqual([{ entity_id: alpha, a: 2599, paid_by: 'other_entity' }])
    const t2 = (await q(`select add_card_purchase($1, '2026-12-10', 999, 'STEAM GAMES', 'Steam') as id`, [card])).rows[0].id
    expect((await q(`select suggested_code from card_purchases where id = $1`, [t2])).rows[0].suggested_code).toBe('6500')
    // Voiding sends it back to the inbox.
    const d = (await q(`select id from expense_details where source_transaction_id = $1 and status = 'posted'`, [t])).rows[0].id
    await q(`select void_expense($1)`, [d])
    expect((await q(`select review_status from card_purchases where id = $1`, [t])).rows[0].review_status).toBe('unreviewed')
  })
})

test('shared with chosen businesses only, and Quick Expense shared entries can be marked shared', async () => {
  await as(db, owner, async (q) => {
    const t = (await q(`select add_card_purchase($1, '2026-12-10', 501, 'Zoom', null) as id`, [card])).rows[0].id
    await q(`select route_card_purchase($1, 'shared', '6300', null, $2::uuid[])`, [t, [alpha, beta]])
    expect((await q(`select amount_minor::int as a from expense_register where source_transaction_id = $1 order by a desc`, [t])).rows.map((r) => r.a)).toEqual([251, 250])
    const ids = (await q(`select record_split_expense($1, '2026-12-10', 'Domain', $2::jsonb) as ids`, [card, JSON.stringify([
      { entity: alpha, expense_account: (await q(`select id from accounts where entity_id = $1 and code = '6400'`, [alpha])).rows[0].id, amount_minor: '100' },
      { entity: beta, expense_account: (await q(`select id from accounts where entity_id = $1 and code = '6400'`, [beta])).rows[0].id, amount_minor: '100' },
    ])])).rows[0].ids
    await q(`select mark_shared_expense($1::uuid[])`, [ids])
    expect((await q(`select count(*)::int as n from card_purchases where routed_to = 'shared'`)).rows[0].n).toBe(2) // each test rolls back
  })
})

test('an imported row matching a hand-entered one is flagged; unassigned card purchases stay out of Cash Flow', async () => {
  await as(db, owner, async (q) => {
    await q(`select add_card_purchase($1, '2026-12-01', 4200, 'Figma', 'Figma')`, [card])
    await q(`select import_transactions($1, $2::jsonb)`, [card, JSON.stringify([{ date: '2026-12-03', amount_minor: -4200, description: 'FIGMA.COM' }])])
    const rows = (await q(`select source, possible_duplicate from card_purchases where amount_minor = -4200 order by source`)).rows
    expect(rows).toEqual([{ source: 'csv', possible_duplicate: true }, { source: 'manual', possible_duplicate: false }])
    expect((await q(`select count(*)::int as n from cash_flow_items where entity_id = $1 and amount_minor = 4200`, [holdco])).rows[0].n).toBe(0)
  })
})
