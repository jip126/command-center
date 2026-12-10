// M2: double-entry ledger. Acceptance scenario 16 plus ledger isolation.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { as, asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

type Q = Parameters<Parameters<typeof as>[2]>[0]

let db: Db
let owner: string
let other: string
let entity: string
let otherEntity: string

async function account(q: Q, entityId: string, code: string): Promise<string> {
  return (await q('select id from accounts where entity_id = $1 and code = $2', [entityId, code])).rows[0].id
}

/** Creates a draft entry with the given [accountCode, debitCents, creditCents] lines. */
async function draft(q: Q, entityId: string, date: string, lines: [string, number, number][], memo = 'test') {
  const id = (await q(`insert into journal_entries (entity_id, entry_date, memo, source_type)
                       values ($1, $2, $3, 'manual') returning id`, [entityId, date, memo])).rows[0].id
  let n = 1
  for (const [code, dr, cr] of lines) {
    await q(`insert into journal_lines (entry_id, entity_id, line_no, account_id, debit_minor, credit_minor)
             values ($1, $2, $3, $4, $5, $6)`, [id, entityId, n++, await account(q, entityId, code), dr, cr])
  }
  return id as string
}

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  other = await createUser(db, { portfolioOwner: true })
  entity = await createEntity(db, owner, 'Alpha Games LLC')
  otherEntity = await createEntity(db, other, 'Beta Apps LLC')
})
afterAll(async () => { await db?.close() })

describe('Chart of accounts', () => {
  test('every new entity gets its own starter chart', async () => {
    const n = await as(db, owner, async (q) =>
      (await q('select count(*)::int as n from accounts where entity_id = $1', [entity])).rows[0].n)
    expect(n).toBe(27)
  })

  test('amount columns are integers, never floating point', async () => {
    const r = await db.admin.query(`select column_name, data_type from information_schema.columns
      where table_name = 'journal_lines' and column_name in ('debit_minor', 'credit_minor') order by 1`)
    expect(r.rows.map((x) => x.data_type)).toEqual(['bigint', 'bigint'])
  })
})

describe('Scenario 16: posted entries stay balanced and immutable', () => {
  test('a balanced entry posts', async () => {
    await as(db, owner, async (q) => {
      // Owner pays a $99.00 developer account fee personally and contributes it.
      const id = await draft(q, entity, '2026-03-05', [['6500', 9900, 0], ['3000', 0, 9900]])
      await q('select post_journal_entry($1)', [id])
      const row = (await q('select status, posted_by from journal_entries where id = $1', [id])).rows[0]
      expect(row).toEqual({ status: 'posted', posted_by: owner })
    })
  })

  test('an unbalanced entry is rejected', async () => {
    await as(db, owner, async (q) => {
      const id = await draft(q, entity, '2026-03-05', [['6500', 9900, 0], ['3000', 0, 9800]])
      await expect(q('select post_journal_entry($1)', [id])).rejects.toThrow(/not balanced/)
    })
  })

  test('a one-line entry is rejected', async () => {
    await as(db, owner, async (q) => {
      const id = await draft(q, entity, '2026-03-05', [['6500', 100, 0]])
      await expect(q('select post_journal_entry($1)', [id])).rejects.toThrow(/at least two lines/)
    })
  })

  test('entries cannot be inserted directly as posted', async () => {
    await expect(as(db, owner, (q) =>
      q(`insert into journal_entries (entity_id, entry_date, status) values ($1, '2026-03-01', 'posted')`, [entity])))
      .rejects.toThrow(/created as drafts/)
  })

  test('a line with both or neither side is rejected', async () => {
    await as(db, owner, async (q) => {
      await expect(draft(q, entity, '2026-03-05', [['6500', 100, 100]])).rejects.toThrow(/check constraint/)
    })
    await as(db, owner, async (q) => {
      await expect(draft(q, entity, '2026-03-05', [['6500', 0, 0]])).rejects.toThrow(/check constraint/)
    })
  })

  test('posted entries and their lines cannot be changed or deleted', async () => {
    const id = await asCommit(db, owner, async (q) => {
      const e = await draft(q, entity, '2026-04-01', [['6300', 2000, 0], ['2000', 0, 2000]])
      await q('select post_journal_entry($1)', [e])
      return e
    })
    await expect(as(db, owner, (q) => q(`update journal_entries set memo = 'edited' where id = $1`, [id])))
      .rejects.toThrow(/cannot be changed/)
    await expect(as(db, owner, (q) => q(`update journal_entries set status = 'draft' where id = $1`, [id])))
      .rejects.toThrow(/cannot be changed/)
    await expect(as(db, owner, (q) => q(`update journal_lines set debit_minor = 1 where entry_id = $1`, [id])))
      .rejects.toThrow(/posted journal entry cannot be changed/)
    await expect(as(db, owner, (q) => q(`delete from journal_lines where entry_id = $1`, [id])))
      .rejects.toThrow(/posted journal entry cannot be changed/)
    // Even the database superuser path (service role) is blocked by the triggers.
    await expect(db.admin.query(`delete from journal_entries where id = $1`, [id])).rejects.toThrow(/cannot be deleted/)
  })

  test('a correction is a linked reversing entry, and an entry can be reversed only once', async () => {
    await as(db, owner, async (q) => {
      const e = await draft(q, entity, '2026-04-10', [['6400', 1234, 0], ['2000', 0, 1234]])
      await q('select post_journal_entry($1)', [e])
      const rev = (await q('select reverse_journal_entry($1) as id', [e])).rows[0].id
      const lines = (await q(`select debit_minor::int as dr, credit_minor::int as cr from journal_lines
                              where entry_id = $1 order by line_no`, [rev])).rows
      expect(lines).toEqual([{ dr: 0, cr: 1234 }, { dr: 1234, cr: 0 }])
      const link = (await q('select reverses_entry_id, status from journal_entries where id = $1', [rev])).rows[0]
      expect(link).toEqual({ reverses_entry_id: e, status: 'posted' })
      await expect(q('select reverse_journal_entry($1)', [e])).rejects.toThrow(/duplicate key/)
    })
  })

  test('closed periods reject new postings until reopened', async () => {
    await as(db, owner, async (q) => {
      await q(`select set_period_status($1, '2026-01-01', 'closed')`, [entity])
      const e = await draft(q, entity, '2026-01-20', [['6600', 5000, 0], ['1000', 0, 5000]])
      await expect(q('savepoint s; select post_journal_entry($1)'.replace('$1', `'${e}'`))).rejects.toThrow(/is closed/)
      await q('rollback to savepoint s')
      await q(`select set_period_status($1, '2026-01-01', 'open')`, [entity])
      await q('select post_journal_entry($1)', [e])
    })
  })

  test('the trial balance of every entity nets to zero', async () => {
    const totals = await as(db, owner, async (q) =>
      (await q(`select entity_id, sum(debit_minor)::bigint as dr, sum(credit_minor)::bigint as cr
                from trial_balance group by entity_id`)).rows)
    expect(totals.length).toBeGreaterThan(0)
    for (const t of totals) expect(t.dr).toBe(t.cr)
  })
})

describe('Ledger isolation between entities', () => {
  test('a line cannot use another entity\'s account', async () => {
    const otherAccount = (await db.admin.query('select id from accounts where entity_id = $1 limit 1', [otherEntity])).rows[0].id
    await as(db, owner, async (q) => {
      const e = (await q(`insert into journal_entries (entity_id, entry_date) values ($1, '2026-03-01') returning id`, [entity])).rows[0].id
      await expect(q(`insert into journal_lines (entry_id, entity_id, line_no, account_id, debit_minor)
                      values ($1, $2, 1, $3, 100)`, [e, entity, otherAccount])).rejects.toThrow(/foreign key/)
    })
  })

  test('another owner cannot see, post into or reverse this entity\'s ledger', async () => {
    const posted = await asCommit(db, owner, async (q) => {
      const e = await draft(q, entity, '2026-05-01', [['6200', 50000, 0], ['3000', 0, 50000]])
      await q('select post_journal_entry($1)', [e])
      return e
    })
    await as(db, other, async (q) => {
      expect((await q('select count(*)::int as n from journal_entries where entity_id = $1', [entity])).rows[0].n).toBe(0)
      expect((await q('select count(*)::int as n from trial_balance where entity_id = $1', [entity])).rows[0].n).toBe(0)
      expect((await q('select count(*)::int as n from ledger_lines where entity_id = $1', [entity])).rows[0].n).toBe(0)
    })
    await expect(as(db, other, (q) => q('select reverse_journal_entry($1)', [posted]))).rejects.toThrow(/not found or not accessible/)
    await expect(as(db, other, (q) =>
      q(`insert into journal_entries (entity_id, entry_date) values ($1, '2026-05-02')`, [entity])))
      .rejects.toThrow(/row-level security/)
    await expect(as(db, other, (q) => q(`select set_period_status($1, '2026-05-01', 'closed')`, [entity])))
      .rejects.toThrow(/Only an owner/)
  })

  test('viewers can read the ledger but not write to it', async () => {
    const viewer = await createUser(db)
    await asCommit(db, owner, (q) =>
      q(`insert into entity_memberships (user_id, entity_id, role) values ($1, $2, 'viewer')`, [viewer, entity]))
    await as(db, viewer, async (q) => {
      expect((await q('select count(*)::int as n from journal_entries')).rows[0].n).toBeGreaterThan(0)
    })
    await expect(as(db, viewer, (q) =>
      q(`insert into journal_entries (entity_id, entry_date) values ($1, '2026-05-02')`, [entity])))
      .rejects.toThrow(/row-level security/)
  })

  test('ledger changes are audited', async () => {
    const n = await as(db, owner, async (q) =>
      (await q(`select count(*)::int as n from audit_log where table_name = 'journal_entries' and entity_id = $1`, [entity])).rows[0].n)
    expect(n).toBeGreaterThan(0)
  })
})
