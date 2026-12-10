// M4: spending. Acceptance scenarios 5, 7, 8, 9, 10, 11 and 13.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { as, asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

type Q = Parameters<Parameters<typeof as>[2]>[0]

let db: Db
let owner: string
let stranger: string
let alpha: string // Alpha Games LLC
let beta: string // Beta Apps LLC, same owner
let alphaChecking: string
let alphaCard: string
let betaChecking: string
let personalCard: string
let game: string // product of alpha

const acct = async (q: Q, entity: string, code: string) =>
  (await q('select id from accounts where entity_id = $1 and code = $2', [entity, code])).rows[0].id as string

const balance = async (q: Q, entity: string, code: string) =>
  BigInt((await q(`select coalesce(sum(debit_minor - credit_minor), 0)::text as b from ledger_lines
                   where entity_id = $1 and account_code = $2`, [entity, code])).rows[0].b)

const txn = async (q: Q, account: string, date: string, amount: number, description: string) =>
  (await q(`insert into source_transactions (financial_account_id, source, transaction_date, amount_minor, description, fingerprint)
            values ($1, 'manual', $2, $3, $4, transaction_fingerprint($2::date, $3::bigint, $4)) returning id`,
  [account, date, amount, description])).rows[0].id as string

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  stranger = await createUser(db, { portfolioOwner: true })
  alpha = await createEntity(db, owner, 'Alpha Games LLC')
  beta = await createEntity(db, owner, 'Beta Apps LLC')
  await asCommit(db, owner, async (q) => {
    const fa = async (entity: string | null, nickname: string, type: string, mask: string) =>
      (await q(`insert into financial_accounts (entity_id, ownership, nickname, account_type, mask, institution)
                values ($1, $2, $3, $4, $5, 'Test Bank') returning id`,
      [entity, entity ? 'business' : 'personal', nickname, type, mask])).rows[0].id as string
    alphaChecking = await fa(alpha, 'Alpha checking', 'checking', '1111')
    alphaCard = await fa(alpha, 'Alpha card', 'credit_card', '2222')
    betaChecking = await fa(beta, 'Beta checking', 'checking', '3333')
    personalCard = await fa(null, 'My personal card', 'credit_card', '4444')
    game = (await q(`insert into products (entity_id, name, product_type) values ($1, 'Puzzle Quest', 'game') returning id`, [alpha])).rows[0].id
  })
})
afterAll(async () => { await db?.close() })

describe('Financial accounts', () => {
  test('a business account gets its own ledger account; a personal one does not', async () => {
    await asCommit(db, owner, async (q) => {
      const rows = (await q(`select f.nickname, a.subtype, a.account_type from financial_accounts f
                             left join accounts a on a.id = f.ledger_account_id order by f.nickname`)).rows
      expect(rows).toEqual([
        { nickname: 'Alpha card', subtype: 'credit_card', account_type: 'liability' },
        { nickname: 'Alpha checking', subtype: 'bank', account_type: 'asset' },
        { nickname: 'Beta checking', subtype: 'bank', account_type: 'asset' },
        { nickname: 'My personal card', subtype: null, account_type: null },
      ])
    })
  })

  test('another user cannot see these accounts, including the personal card', async () => {
    const n = await as(db, stranger, async (q) => (await q('select count(*)::int as n from financial_accounts')).rows[0].n)
    expect(n).toBe(0)
  })

  test('only the last 2 to 4 digits of an account number can be stored', async () => {
    await expect(as(db, owner, (q) => q(`insert into financial_accounts (entity_id, ownership, nickname, account_type, mask)
      values ($1, 'business', 'x', 'checking', '123456789')`, [alpha]))).rejects.toThrow(/check constraint/)
  })
})

describe('Scenario 10: duplicate imports are detected', () => {
  const rows = [
    { date: '2026-03-01', amount_minor: -99, description: 'APPLE.COM/BILL' },
    { date: '2026-03-01', amount_minor: -99, description: 'APPLE.COM/BILL' }, // a genuine second charge
    { date: '2026-03-02', amount_minor: -2500, description: 'GITHUB  INC' },
    { date: '2026-03-05', amount_minor: 50000, description: 'Owner deposit' },
  ]

  test('importing the same file twice adds nothing the second time', async () => {
    await asCommit(db, owner, async (q) => {
      const first = (await q('select import_transactions($1, $2::jsonb, $3) as r', [alphaChecking, JSON.stringify(rows), 'march.csv'])).rows[0].r
      expect(first).toMatchObject({ rows: 4, imported: 4, duplicates: 0 })
      const second = (await q('select import_transactions($1, $2::jsonb, $3) as r', [alphaChecking, JSON.stringify(rows), 'march.csv'])).rows[0].r
      expect(second).toMatchObject({ rows: 4, imported: 0, duplicates: 4 })
      // A later export that overlaps adds only the new row; whitespace and case changes still match.
      const overlap = [{ date: '2026-03-02', amount_minor: -2500, description: 'github inc' },
                       { date: '2026-03-09', amount_minor: -1200, description: 'Domain renewal' }]
      const third = (await q('select import_transactions($1, $2::jsonb) as r', [alphaChecking, JSON.stringify(overlap)])).rows[0].r
      expect(third).toMatchObject({ rows: 2, imported: 1, duplicates: 1 })
      const n = (await q('select count(*)::int as n from source_transactions where financial_account_id = $1', [alphaChecking])).rows[0].n
      expect(n).toBe(5)
    })
  })

  test('another user cannot import into this account', async () => {
    await expect(as(db, stranger, (q) => q('select import_transactions($1, $2::jsonb)', [alphaChecking, JSON.stringify(rows)])))
      .rejects.toThrow(/not accessible/)
  })
})

describe('Expense posting', () => {
  test('a business-paid expense hits the expense account and the card liability', async () => {
    await asCommit(db, owner, async (q) => {
      const t = await txn(q, alphaCard, '2026-04-02', -1999, 'Unity Pro')
      await q('select post_expense($1, $2, $3, $4, $5)', [t, alpha, await acct(q, alpha, '6200'), game, 'Unity'])
      expect(await balance(q, alpha, '6200')).toBe(1999n)
      const card = (await q(`select a.code from financial_accounts f join accounts a on a.id = f.ledger_account_id where f.id = $1`, [alphaCard])).rows[0].code
      expect(await balance(q, alpha, card)).toBe(-1999n)
      const a6200 = await acct(q, alpha, '6200')
      await q('savepoint s')
      await expect(q('select post_expense($1, $2, $3)', [t, alpha, a6200])).rejects.toThrow(/already/)
      await q('rollback to savepoint s')
    })
  })

  test('an owner-paid expense requires the owner to choose contribution or loan, and records it', async () => {
    await asCommit(db, owner, async (q) => {
      const t = await txn(q, personalCard, '2026-04-03', -9900, 'Google Play developer fee')
      const a6500 = await acct(q, alpha, '6500')
      await q('savepoint s')
      await expect(q('select post_expense($1, $2, $3)', [t, alpha, a6500])).rejects.toThrow(/contribution or an amount due/)
      await q('rollback to savepoint s')
      await q('select post_expense($1, $2, $3, null, null, $4)', [t, alpha, await acct(q, alpha, '6500'), 'contribution'])
      expect(await balance(q, alpha, '6500')).toBe(9900n)
      expect(await balance(q, alpha, '3000')).toBe(-9900n) // credit balance in owner contributions
    })
  })

  test('voiding reverses the entries and frees the transaction for recategorizing', async () => {
    await asCommit(db, owner, async (q) => {
      const t = await txn(q, alphaCard, '2026-04-04', -500, 'Wrong category')
      const d = (await q('select post_expense($1, $2, $3) as id', [t, alpha, await acct(q, alpha, '6800')])).rows[0].id
      await q('select void_expense($1)', [d])
      expect(await balance(q, alpha, '6800')).toBe(0n)
      const state = (await q('select kind, review_status from source_transactions where id = $1', [t])).rows[0]
      expect(state).toEqual({ kind: null, review_status: 'unreviewed' })
      await q('select post_expense($1, $2, $3)', [t, alpha, await acct(q, alpha, '6400')])
      expect(await balance(q, alpha, '6400')).toBe(500n)
    })
  })

  test('posted expense fields that affect the ledger cannot be edited directly', async () => {
    await asCommit(db, owner, async (q) => {
      const t = await txn(q, alphaCard, '2026-04-05', -700, 'Fonts')
      const d = (await q('select post_expense($1, $2, $3) as id', [t, alpha, await acct(q, alpha, '6200')])).rows[0].id
      await q(`update expense_details set notes = 'license for 2 seats', tax_label = 'software' where id = $1`, [d])
      const a6900 = await acct(q, alpha, '6900')
      await q('savepoint s')
      await expect(q(`update expense_details set expense_account_id = $2 where id = $1`, [d, a6900])).rejects.toThrow(/void it/)
      await q('rollback to savepoint s')
    })
  })

  test('manual expense entry records the evidence and posts it in one step', async () => {
    await asCommit(db, owner, async (q) => {
      const d = (await q(`select record_manual_expense($1, '2026-04-06', 1500, 'Domain', $2, $3, null, 'Namecheap') as id`,
        [alphaChecking, alpha, await acct(q, alpha, '6400')])).rows[0].id
      const row = (await q(`select t.source, t.amount_minor::int, d.vendor from expense_details d
                            join source_transactions t on t.id = d.source_transaction_id where d.id = $1`, [d])).rows[0]
      expect(row).toEqual({ source: 'manual', amount_minor: -1500, vendor: 'Namecheap' })
    })
  })

  test('another user cannot post or void expenses here', async () => {
    const t = await asCommit(db, owner, (q) => txn(q, alphaCard, '2026-04-07', -100, 'x'))
    const a6200 = (await db.admin.query(`select id from accounts where entity_id = $1 and code = '6200'`, [alpha])).rows[0].id
    await expect(as(db, stranger, (q) => q('select post_expense($1, $2, $3)', [t, alpha, a6200]))).rejects.toThrow(/not accessible|cannot post/)
  })
})

describe('Scenario 11: credit card payments are not double-counted', () => {
  test('paying the card bill is a transfer and adds no expense', async () => {
    await asCommit(db, owner, async (q) => {
      const before = BigInt((await q(`select coalesce(sum(amount_minor),0)::text as s from expense_register where entity_id = $1`, [alpha])).rows[0].s)
      const card = (await q(`select a.code from financial_accounts f join accounts a on a.id = f.ledger_account_id where f.id = $1`, [alphaCard])).rows[0].code
      const cardBefore = await balance(q, alpha, card)
      const out = await txn(q, alphaChecking, '2026-04-20', -1999, 'PAYMENT TO CARD')
      const into = await txn(q, alphaCard, '2026-04-21', 1999, 'PAYMENT THANK YOU')
      const candidates = (await q('select out_id, in_id from transfer_candidates where out_id = $1', [out])).rows
      expect(candidates).toEqual([{ out_id: out, in_id: into }])
      await q('select post_transfer($1, $2)', [out, into])
      const after = BigInt((await q(`select coalesce(sum(amount_minor),0)::text as s from expense_register where entity_id = $1`, [alpha])).rows[0].s)
      expect(after).toBe(before)
      const kinds = (await q('select kind from source_transactions where id in ($1, $2)', [out, into])).rows.map((r) => r.kind)
      expect(kinds).toEqual(['card_payment', 'card_payment'])
      // The card liability went down by the payment.
      expect(await balance(q, alpha, card)).toBe(cardBefore + 1999n)
    })
  })

  test('a categorized transaction cannot also be treated as a transfer', async () => {
    await asCommit(db, owner, async (q) => {
      const out = await txn(q, alphaChecking, '2026-05-01', -300, 'x')
      const into = await txn(q, alphaCard, '2026-05-01', 300, 'y')
      await q('select post_expense($1, $2, $3)', [out, alpha, await acct(q, alpha, '6900')])
      await q('savepoint s')
      await expect(q('select post_transfer($1, $2)', [out, into])).rejects.toThrow(/already categorized/)
      await q('rollback to savepoint s')
    })
  })

  test('money from a personal account into a business account is an owner contribution', async () => {
    await asCommit(db, owner, async (q) => {
      const before = await balance(q, beta, '3000')
      const out = await txn(q, personalCard, '2026-05-02', -100000, 'Transfer to Beta')
      const into = await txn(q, betaChecking, '2026-05-02', 100000, 'Deposit')
      await q('select post_transfer($1, $2)', [out, into])
      expect(await balance(q, beta, '3000')).toBe(before - 100000n)
    })
  })
})

describe('Scenario 8: intercompany accounting is distinct from management allocations', () => {
  test('one entity paying for another records linked due-to and due-from entries in both ledgers', async () => {
    await asCommit(db, owner, async (q) => {
      const t = await txn(q, alphaChecking, '2026-05-10', -4000, 'Beta legal fees')
      await q('select post_expense($1, $2, $3)', [t, beta, await acct(q, beta, '6600')])
      expect(await balance(q, beta, '6600')).toBe(4000n)
      expect(await balance(q, beta, '2200')).toBe(-4000n) // Beta owes Alpha
      expect(await balance(q, alpha, '1300')).toBe(4000n) // Alpha is owed by Beta
      expect(await balance(q, alpha, '6600')).toBe(0n) // not an Alpha expense
      const groups = (await q(`select count(distinct intercompany_group_id)::int as g, count(*)::int as n
                               from journal_entries where source_id = $1`, [t])).rows[0]
      expect(groups).toEqual({ g: 1, n: 2 })
    })
  })

  test('a management allocation changes no ledger balances', async () => {
    await asCommit(db, owner, async (q) => {
      const t = await txn(q, personalCard, '2026-05-11', -3000, 'Shared design tool')
      await q('select post_expense($1, $2, $3, null, null, $4)', [t, alpha, await acct(q, alpha, '6300'), 'due_to_owner'])
      const entriesBefore = (await q('select count(*)::int as n from journal_entries')).rows[0].n
      const betaBefore = await balance(q, beta, '6300')
      const set = (await q(`insert into allocation_sets (source_transaction_id, method, total_minor, created_by)
                            values ($1, 'equal', 3000, $2) returning id`, [t, owner])).rows[0].id
      await q(`insert into allocation_lines (allocation_set_id, entity_id, amount_minor) values ($1, $2, 1500), ($1, $3, 1500)`, [set, alpha, beta])
      await q('set constraints all immediate')
      expect((await q('select count(*)::int as n from journal_entries')).rows[0].n).toBe(entriesBefore)
      expect(await balance(q, beta, '6300')).toBe(betaBefore)
      const view = (await q(`select entity_id, amount_minor::int from allocation_view where allocation_set_id = $1 order by amount_minor, entity_id`, [set])).rows
      expect(view.length).toBe(2)
    })
  })
})

describe('Scenario 7: shared expenses allocate exactly', () => {
  test('allocations that do not add up to the source amount are rejected', async () => {
    await asCommit(db, owner, async (q) => {
      const t = await txn(q, alphaChecking, '2026-05-12', -1000, 'Shared hosting')
      const set = (await q(`insert into allocation_sets (source_transaction_id, method, total_minor, created_by)
                            values ($1, 'equal', 1000, $2) returning id`, [t, owner])).rows[0].id
      await q(`insert into allocation_lines (allocation_set_id, entity_id, amount_minor) values ($1, $2, 333), ($1, $3, 333)`, [set, alpha, beta])
      await expect(q('set constraints all immediate')).rejects.toThrow(/total 666 cents/)
    })
  })

  test('the allocation total must equal the transaction amount', async () => {
    await asCommit(db, owner, async (q) => {
      const t = await txn(q, alphaChecking, '2026-05-13', -1000, 'Shared hosting 2')
      const set = (await q(`insert into allocation_sets (source_transaction_id, method, total_minor, created_by)
                            values ($1, 'fixed', 900, $2) returning id`, [t, owner])).rows[0].id
      await q(`insert into allocation_lines (allocation_set_id, entity_id, amount_minor) values ($1, $2, 900)`, [set, alpha])
      await expect(q('set constraints all immediate')).rejects.toThrow(/exactly the source amount/)
    })
  })

  test('a three-way split of $10.00 commits as 3.34 + 3.33 + 3.33', async () => {
    await asCommit(db, owner, async (q) => {
      const t = await txn(q, alphaChecking, '2026-05-14', -1000, 'Shared hosting 3')
      const gamma = (await q(`select create_legal_entity('Gamma Web', 'development', 'not_formed') as id`)).rows[0].id
      const set = (await q(`insert into allocation_sets (source_transaction_id, method, total_minor, created_by)
                            values ($1, 'equal', 1000, $2) returning id`, [t, owner])).rows[0].id
      await q(`insert into allocation_lines (allocation_set_id, entity_id, amount_minor)
               values ($1, $2, 334), ($1, $3, 333), ($1, $4, 333)`, [set, alpha, beta, gamma])
      await q('set constraints all immediate')
    })
  })
})

describe('Scenario 9: product expenses do not duplicate entity expenses', () => {
  test('product totals are a subset of the entity total, never added on top', async () => {
    await asCommit(db, owner, async (q) => {
      const r = (await q(`select sum(amount_minor)::int as total,
                                 sum(amount_minor) filter (where product_id is not null)::int as product,
                                 sum(amount_minor) filter (where product_id is null)::int as unassigned,
                                 count(*)::int as lines
                          from expense_register where entity_id = $1`, [alpha])).rows[0]
      expect(r.product + r.unassigned).toBe(r.total)
      expect(r.product).toBe(1999)
      // Each expense appears exactly once in the register.
      const dupes = (await q(`select count(*)::int as n from (select entry_id, account_id from expense_register
                              group by 1, 2 having count(*) > 1) x`)).rows[0].n
      expect(dupes).toBe(0)
    })
  })
})

describe('Scenario 5 and 13: zero revenue and no Plaid', () => {
  test('an entity with no revenue has a clean, balanced ledger and nothing flags it', async () => {
    await asCommit(db, owner, async (q) => {
      const revenue = await balance(q, alpha, '4000')
      expect(revenue).toBe(0n)
      const tb = (await q(`select sum(debit_minor)::text as d, sum(credit_minor)::text as c from trial_balance where entity_id = $1`, [alpha])).rows[0]
      expect(tb.d).toBe(tb.c)
    })
  })

  test('all of the above ran with manual and CSV data only (no Plaid objects exist)', async () => {
    const r = await db.admin.query(`select count(*)::int as n from information_schema.tables where table_name ilike '%plaid%'`)
    expect(r.rows[0].n).toBe(0)
  })
})

describe('Subscriptions and budgets', () => {
  test('a subscription allocated across products must add up, and budget vs actual reads the ledger', async () => {
    await asCommit(db, owner, async (q) => {
      const sub = (await q(`insert into subscriptions (entity_id, vendor, service, amount_minor, billing_frequency, next_renewal_date, paying_financial_account_id)
                            values ($1, 'Figma', 'Professional', 1500, 'monthly', '2026-06-01', $2) returning id`, [alpha, alphaCard])).rows[0].id
      const set = (await q(`insert into allocation_sets (subscription_id, method, total_minor, created_by) values ($1, 'percentage', 1500, $2) returning id`, [sub, owner])).rows[0].id
      await q(`insert into allocation_lines (allocation_set_id, entity_id, product_id, amount_minor, weight) values ($1, $2, $3, 1500, 100)`, [set, alpha, game])
      await q('set constraints all immediate')
      await q(`insert into budgets (entity_id, account_id, month, amount_minor) values ($1, $2, '2026-04-01', 5000)`, [alpha, await acct(q, alpha, '6200')])
      const bva = (await q(`select budget_minor::int, actual_minor::int from budget_vs_actual where entity_id = $1`, [alpha])).rows[0]
      expect(bva).toEqual({ budget_minor: 5000, actual_minor: 1999 + 700 })
    })
  })

  test('another user cannot see subscriptions, allocations or budgets', async () => {
    await as(db, stranger, async (q) => {
      for (const t of ['subscriptions', 'allocation_sets', 'allocation_lines', 'budgets', 'expense_details', 'source_transactions', 'expense_register']) {
        expect((await q(`select count(*)::int as n from ${t}`)).rows[0].n, t).toBe(0)
      }
    })
  })
})

describe('save_allocation', () => {
  test('replaces an allocation atomically and rejects totals that do not match', async () => {
    await asCommit(db, owner, async (q) => {
      const t = await txn(q, alphaChecking, '2026-06-01', -1000, 'Shared analytics')
      const lines = (a: number, b: number) => JSON.stringify([{ entity_id: alpha, amount_minor: a }, { entity_id: beta, amount_minor: b }])
      await q(`select save_allocation($1, null, 'equal', 1000, $2::jsonb)`, [t, lines(500, 500)])
      await q(`select save_allocation($1, null, 'percentage', 1000, $2::jsonb)`, [t, lines(700, 300)])
      const rows = (await q(`select amount_minor::int from allocation_view where source_transaction_id = $1 order by 1`, [t])).rows
      expect(rows.map((r) => r.amount_minor)).toEqual([300, 700])
      await q('savepoint s')
      await expect(q(`select save_allocation($1, null, 'fixed', 1000, $2::jsonb)`, [t, lines(700, 200)])).rejects.toThrow(/total 900 cents/)
      await q('rollback to savepoint s')
    })
  })

  test('another user cannot allocate this transaction', async () => {
    const t = await asCommit(db, owner, (q) => txn(q, alphaChecking, '2026-06-02', -1000, 'Shared analytics 2'))
    await expect(as(db, stranger, (q) => q(`select save_allocation($1, null, 'equal', 1000, $2::jsonb)`,
      [t, JSON.stringify([{ entity_id: alpha, amount_minor: 1000 }])]))).rejects.toThrow(/row-level security/)
  })
})
