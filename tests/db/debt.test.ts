// Financial accounts per business: debt tracking and "no outstanding debt".
import { afterAll, beforeAll, expect, test } from 'vitest'
import { as, asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let alpha: string
let beta: string

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  alpha = await createEntity(db, owner, 'Alpha Games LLC')
  beta = await createEntity(db, owner, 'Beta Apps LLC')
})
afterAll(async () => { await db?.close() })

const debtTask = async (q: (s: string, p?: unknown[]) => Promise<{ rows: { status: string }[] }>, e: string) =>
  (await q(`select status from tasks where entity_id = $1 and template_code = 'debt_status'`, [e])).rows[0].status

test('a new business starts with no debt and the item done; unticking reopens it', async () => {
  await as(db, owner, async (q) => {
    expect((await q('select debt_status from legal_entities where id = $1', [alpha])).rows[0].debt_status).toBe('none')
    expect(await debtTask(q, alpha)).toBe('done')
    await q(`update legal_entities set debt_status = 'unknown' where id = $1`, [alpha])
    expect(await debtTask(q, alpha)).toBe('not_started')
    await q(`update legal_entities set debt_status = 'none' where id = $1`, [alpha])
    expect(await debtTask(q, alpha)).toBe('done')
    expect((await q('select debt_status_confirmed_at from legal_entities where id = $1', [alpha])).rows[0].debt_status_confirmed_at).not.toBeNull()
  })
})

test('a line of credit flips the business to has-debt, and the item stays open until it is fully described', async () => {
  await asCommit(db, owner, async (q) => {
    await q(`update legal_entities set debt_status = 'none' where id = $1`, [beta])
    const loc = (await q(`insert into financial_accounts (entity_id, ownership, nickname, account_type, institution, mask, current_balance_minor)
                          values ($1, 'business', 'Credit line', 'line_of_credit', 'Test Bank', '9876', 50000) returning id, ledger_account_id`, [beta])).rows[0]
    expect((await q('select debt_status from legal_entities where id = $1', [beta])).rows[0].debt_status).toBe('has_debt')
    expect((await q('select subtype from accounts where id = $1', [loc.ledger_account_id])).rows[0].subtype).toBe('loan_payable')
    expect(await debtTask(q, beta)).toBe('not_started')
    const gaps = (await q('select missing from financial_account_gaps where id = $1', [loc.id])).rows[0].missing
    expect(gaps).toEqual(['credit_limit', 'interest_rate', 'payment_due_day', 'minimum_payment'])
    await q(`update financial_accounts set credit_limit_minor = 1000000, interest_rate_bps = 1199, payment_due_day = 15,
             minimum_payment_minor = 2500 where id = $1`, [loc.id])
    expect(await debtTask(q, beta)).toBe('done')
    // Saying "no debt" while it still has a balance is refused.
    await q('savepoint s')
    await expect(q(`update legal_entities set debt_status = 'none' where id = $1`, [beta])).rejects.toThrow(/still has a loan/)
    await q('rollback to savepoint s')
    // Paid off: now "no debt" is allowed.
    await q(`update financial_accounts set current_balance_minor = 0 where id = $1`, [loc.id])
    await q(`update legal_entities set debt_status = 'none' where id = $1`, [beta])
    expect(await debtTask(q, beta)).toBe('done')
  })
})

test('missing bank details are reported', async () => {
  await as(db, owner, async (q) => {
    const id = (await q(`insert into financial_accounts (entity_id, ownership, nickname, account_type) values ($1, 'business', 'Checking', 'checking') returning id`, [alpha])).rows[0].id
    expect((await q('select missing from financial_account_gaps where id = $1', [id])).rows[0].missing).toEqual(['institution', 'last_digits', 'balance'])
  })
})
