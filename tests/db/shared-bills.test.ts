// CODB bills: recurring costs (phone, internet, AI, rent...). Each payment goes to one business (Patrick 2026-12-15).
import { afterAll, beforeAll, expect, test } from 'vitest'
import { as, asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let other: string
let alpha: string
let beta: string
let gamma: string
let card: string

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  other = await createUser(db)
  alpha = await createEntity(db, owner, 'Alpha Games LLC')
  beta = await createEntity(db, owner, 'Beta Apps LLC')
  gamma = await createEntity(db, owner, 'Gamma Labs LLC')
  card = await asCommit(db, owner, async (q) =>
    (await q(`insert into financial_accounts (ownership, nickname, account_type) values ('personal', 'My card', 'credit_card') returning id`)).rows[0].id)
})
afterAll(async () => { await db?.close() })

async function makeBill(q: (s: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>, opts: { code?: string; method?: string; weights?: [string, number][]; due?: string | null } = {}) {
  const bill = (await q(`insert into shared_bills (name, vendor, category_code, billing_frequency, next_due_date, split_method, paying_financial_account_id)
                         values ('Home office internet', 'Fiber Co', $1, 'monthly', $2, $3, $4) returning id`,
    [opts.code ?? '7420', opts.due === undefined ? '2026-12-15' : opts.due, opts.method ?? 'equal', card])).rows[0].id as string
  for (const [e, w] of opts.weights ?? [[alpha, 1]]) {
    await q('insert into shared_bill_members (bill_id, entity_id, weight) values ($1, $2, $3)', [bill, e, w])
  }
  return bill
}

test('every business gets the utilities and rent categories', async () => {
  const names = (await db.admin.query(`select name from accounts where entity_id = $1 and code between '7400' and '7499' order by code`, [alpha])).rows.map((r) => r.name)
  expect(names).toEqual(['Rent: office or workspace', 'Utilities: phone', 'Utilities: internet', 'Utilities: AI tools and services',
    'Utilities: electricity', 'Utilities: water, sewer and trash', 'Utilities: heating (gas, oil or propane)',
    'Utilities: air conditioning and HVAC service', 'Utilities: other'])
})

test('paying a CODB bill posts the whole amount to its business as a utility, and moves the due date on', async () => {
  await as(db, owner, async (q) => {
    const bill = await makeBill(q)
    await q(`select pay_shared_bill($1, '2026-12-14', 10000, null, 'due_to_owner')`, [bill])
    const reg = (await q(`select entity_id, account_name, amount_minor::int as a, paid_by, vendor from expense_register`)).rows
    expect(reg).toEqual([{ entity_id: alpha, account_name: 'Utilities: internet', a: 10000, paid_by: 'owner_personal', vendor: 'Fiber Co' }])
    const b = (await q('select next_due_date::text as d from shared_bills where id = $1', [bill])).rows[0]
    expect(b.d).toBe('2027-01-15')
    const s = (await q('select entity_id from shared_bill_payment_status where bill_id = $1', [bill])).rows
    expect(s).toEqual([{ entity_id: alpha }])
  })
})

test('a payment can go to another business than the item\'s, and an item has only one business', async () => {
  await as(db, owner, async (q) => {
    const bill = await makeBill(q, { code: '7400', due: null })
    await q(`select pay_shared_bill($1, '2026-12-01', 150000, null, 'contribution', null, $2)`, [bill, beta])
    const reg = (await q(`select entity_id, amount_minor::int as a from expense_register where account_code = '7400'`)).rows
    expect(reg).toEqual([{ entity_id: beta, a: 150000 }])
    await expect(q('insert into shared_bill_members (bill_id, entity_id) values ($1, $2)', [bill, gamma])).rejects.toThrow(/duplicate key/)
  })
})

test('removing a payment reverses every share', async () => {
  await as(db, owner, async (q) => {
    const bill = await makeBill(q, { code: '7450' })
    const pay = (await q(`select pay_shared_bill($1, '2026-12-03', 3000, null, 'due_to_owner') as id`, [bill])).rows[0].id
    await q('select void_shared_bill_payment($1)', [pay])
    expect((await q(`select count(*)::int as n from expense_register where account_code = '7450' and expense_detail_id in (select id from expense_details where status = 'posted')`)).rows[0].n).toBe(0)
    const net = (await q(`select coalesce(sum(amount_minor), 0)::int as n from expense_register where account_code = '7450'`)).rows[0].n
    expect(net).toBe(0)
    const p = (await q('select voided_at is not null as v from shared_bill_payments where id = $1', [pay])).rows[0]
    expect(p.v).toBe(true)
    await expect(q('select void_shared_bill_payment($1)', [pay])).rejects.toThrow(/not found/)
  })
})

test('someone without access to the businesses cannot see or pay the bill', async () => {
  const bill = await asCommit(db, owner, async (q) => makeBill(q, { code: '7430' }))
  await as(db, other, async (q) => {
    expect((await q('select count(*)::int as n from shared_bills')).rows[0].n).toBe(0)
    await expect(q(`select pay_shared_bill($1, '2026-12-04', 2000)`, [bill])).rejects.toThrow(/not found/)
  })
  await as(db, owner, async (q) => {
    const shares = (await q('select entity_id, fraction::float as f from shared_bill_shares where bill_id = $1', [bill])).rows
    expect(shares).toHaveLength(1)
    expect(shares[0].f).toBe(1)
  })
})

test('a due shared bill raises a notification', async () => {
  await as(db, owner, async (q) => {
    await q(`insert into shared_bills (name, category_code, next_due_date) values ('Trash pickup', '7450', current_date + 2)`)
    await q('select refresh_notifications()')
    const n = (await q(`select title, link from notifications where kind = 'shared_bill'`)).rows
    expect(n.some((r) => String(r.title).startsWith('Trash pickup due') && r.link === '/codb')).toBe(true)
  })
})

test('CODB: a payment is logged against its month, and a missing or unattached bill raises an alert', async () => {
  const bill = await asCommit(db, owner, async (q) => {
    const b = await makeBill(q, { code: '7440', due: null })
    await q(`update shared_bills set name = 'Electricity', tracked_since = date_trunc('month', now() - interval '3 months') where id = $1`, [b])
    return b
  })
  await as(db, owner, async (q) => {
    await q('select refresh_notifications()')
    const n = (await q(`select title from notifications where kind = 'codb_missing'`)).rows.map((r) => String(r.title))
    expect(n.some((t) => t.startsWith('Electricity:') && t.endsWith('bill not logged'))).toBe(true)
  })
  await as(db, owner, async (q) => {
    const last = (await q(`select (date_trunc('month', current_date) - interval '1 month')::date::text as m`)).rows[0].m
    const pay = (await q(`select pay_shared_bill($1, current_date - 5, 9000, null, 'due_to_owner', $2::date + 9) as id`, [bill, last])).rows[0].id
    const s = (await q('select period_month::text as m, has_bill from shared_bill_payment_status where payment_id = $1', [pay])).rows[0]
    expect(s).toEqual({ m: last, has_bill: false })
    await q('select refresh_notifications()')
    const n = (await q(`select kind, title from notifications where kind like 'codb%'`)).rows.map((r) => `${r.kind} ${r.title}`)
    expect(n.some((t) => t.startsWith('codb_missing Electricity'))).toBe(false)
    expect(n.some((t) => t.startsWith('codb_attach Electricity: attach the'))).toBe(true)
  })
})

test('moving the month a bill begins clears bell alerts for the months before it', async () => {
  await as(db, owner, async (q) => {
    const b = await makeBill(q, { code: '7430', due: null })
    const missing = async () => {
      await q('select refresh_notifications()')
      return (await q(`select 1 from notifications where dedupe_key like 'codb_missing:' || $1 || ':%'`, [b])).rows.length
    }
    const begins = (month: string) => q(`update shared_bills set tracked_since = date_trunc('month', current_date) + $2::interval where id = $1`, [b, month])
    await begins('-3 months')
    expect(await missing()).toBe(1)
    await begins('0 months')
    expect(await missing()).toBe(0)
    await begins('-1 month')
    expect(await missing()).toBe(1)
  })
})

test('a logged bill can be edited: books reversed and re-recorded, bill copy and due date kept', async () => {
  await as(db, owner, async (q) => {
    const bill = await makeBill(q, { code: '7410', due: '2027-02-15' })
    const pay = (await q(`select pay_shared_bill($1, '2026-11-20', 9000, null, 'due_to_owner', '2026-11-01') as id`, [bill])).rows[0].id
    const doc = (await q(`select create_document($1, 'Bill', 'receipt', false, null, null, null) as id`, [alpha])).rows[0].id
    const line = (await q(`select d.id from expense_details d join shared_bill_payments p on p.source_transaction_id = d.source_transaction_id
                           where p.id = $1 and d.entity_id = $2`, [pay, alpha])).rows[0].id
    await q('select attach_receipt($1, $2)', [line, doc])
    const fresh = (await q(`select update_shared_bill_payment($1, '2026-11-25', 9300, $2, 'due_to_owner', '2026-11-01') as id`, [pay, card])).rows[0].id
    const rows = (await q(`select payment_id, paid_on::text as d, amount_minor::int as a, has_bill, replaced_by from shared_bill_payment_status where bill_id = $1`, [bill])).rows
    const now = rows.find((r) => r.payment_id === fresh)!
    expect([now.d, now.a]).toEqual(['2026-11-25', 9300])
    expect(rows.find((r) => r.payment_id === pay)!.replaced_by).toBe(fresh)
    const docNow = (await q(`select d.receipt_document_id from expense_details d join shared_bill_payments p on p.source_transaction_id = d.source_transaction_id
                             where p.id = $1 and d.entity_id = $2 and d.status = 'posted'`, [fresh, alpha])).rows[0].receipt_document_id
    expect(docNow).toBe(doc)
    const net = (await q(`select entity_id, sum(amount_minor)::int as n from expense_register where account_code = '7410' group by entity_id`)).rows
    expect(net).toEqual([{ entity_id: alpha, n: 9300 }])
    expect((await q('select next_due_date::text as d from shared_bills where id = $1', [bill])).rows[0].d).toBe('2027-03-15')
  })
})

test('the expense list can hide a voided line and its reversal, which cancel out', async () => {
  await as(db, owner, async (q) => {
    const bill = await makeBill(q, { code: '7490', weights: [[alpha, 1]], due: null })
    const pay = (await q(`select pay_shared_bill($1, '2026-11-02', 5000, null, 'due_to_owner') as id`, [bill])).rows[0].id
    await q(`select update_shared_bill_payment($1, '2026-11-03', 4000, $2, 'due_to_owner', null)`, [pay, card])
    const rows = (await q(`select amount_minor::int as a, is_voided from expense_register where account_code = '7490' and entity_id = $1 order by a`, [alpha])).rows
    expect(rows).toEqual([{ a: -5000, is_voided: true }, { a: 4000, is_voided: false }, { a: 5000, is_voided: true }])
  })
})

test('reports leave out changed entries and their reversals; balances unchanged', async () => {
  await as(db, owner, async (q) => {
    const bill = await makeBill(q, { code: '7400', weights: [[beta, 1]], due: null })
    const pay = (await q(`select pay_shared_bill($1, '2026-10-02', 60000, null, 'due_to_owner') as id`, [bill])).rows[0].id
    await q(`select update_shared_bill_payment($1, '2026-10-03', 50000, $2, 'due_to_owner', null)`, [pay, card])
    const act = (await q(`select debit_minor, closing_minor from account_activity($1, '2026-10-01', '2026-10-31') where code = '7400'`, [beta])).rows[0]
    expect(act).toEqual({ debit_minor: '50000', closing_minor: '50000' })
    const lines = (await q(`select count(*)::int as n from ledger_lines where entity_id = $1 and account_code = '7400' and not is_voided`, [beta])).rows[0].n
    expect(lines).toBe(1)
  })
})
