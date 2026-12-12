// Receipts and bills are kept with their expenses (and CODB bills), not in Documents.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { as, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let alpha: string

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  alpha = await createEntity(db, owner, 'Alpha Games LLC')
})
afterAll(async () => { await db?.close() })

test('a stored receipt waits as unattached until it goes on an expense, and attaching files it as a receipt', async () => {
  await as(db, owner, async (q) => {
    const fa = (await q(`insert into financial_accounts (entity_id, ownership, nickname, account_type) values ($1, 'business', 'Ops', 'checking') returning id`, [alpha])).rows[0].id
    const acct = (await q(`select id from accounts where entity_id = $1 and account_type = 'expense' order by code limit 1`, [alpha])).rows[0].id
    const detail = (await q(`select record_manual_expense($1, '2026-12-01', 1299, 'Office Depot', $2, $3, null, 'Office Depot', null, null, null, false) as id`, [fa, alpha, acct])).rows[0].id

    const loose = (await q(`select create_document($1, 'Receipt: Staples', 'receipt') as id`, [alpha])).rows[0].id
    const unattached = async () => (await q('select id from unattached_receipts where entity_id = $1', [alpha])).rows.map((r) => r.id)
    expect(await unattached()).toEqual([loose])

    // A file filed as something else becomes a receipt once it is attached.
    const filedElsewhere = (await q(`select create_document($1, 'Scan', 'other') as id`, [alpha])).rows[0].id
    await q('select attach_receipt($1, $2)', [detail, filedElsewhere])
    expect((await q('select category from documents where id = $1', [filedElsewhere])).rows[0].category).toBe('receipt')
    expect(await unattached()).toEqual([loose])

    // Attaching the loose one replaces the first; a replaced receipt does not come back as unattached.
    await q('select attach_receipt($1, $2)', [detail, loose])
    expect(await unattached()).toEqual([])
  })
})

test('a CODB payment says which document is its bill', async () => {
  await as(db, owner, async (q) => {
    const card = (await q(`insert into financial_accounts (ownership, nickname, account_type) values ('personal', 'My card', 'credit_card') returning id`)).rows[0].id
    const bill = (await q(`insert into shared_bills (name, category_code, billing_frequency, split_method, paying_financial_account_id)
                           values ('Phone', '7410', 'monthly', 'equal', $1) returning id`, [card])).rows[0].id
    await q('insert into shared_bill_members (bill_id, entity_id, weight) values ($1, $2, 1)', [bill, alpha])
    const pay = (await q(`select pay_shared_bill($1, '2026-11-20', 9000, null, 'due_to_owner', '2026-11-01') as id`, [bill])).rows[0].id
    const status = async () => (await q('select has_bill, bill_document_id from shared_bill_payment_status where payment_id = $1', [pay])).rows[0]
    expect(await status()).toEqual({ has_bill: false, bill_document_id: null })
    const doc = (await q(`select create_document($1, 'Bill: Phone Nov 2026', 'receipt') as id`, [alpha])).rows[0].id
    const line = (await q(`select d.id from expense_details d join shared_bill_payments p on p.source_transaction_id = d.source_transaction_id
                           where p.id = $1`, [pay])).rows[0].id
    await q('select attach_receipt($1, $2)', [line, doc])
    expect(await status()).toEqual({ has_bill: true, bill_document_id: doc })
  })
})
