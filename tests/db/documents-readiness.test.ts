// M5: documents, readiness checklist, tasks and notifications.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { as, asCommit, createEntity, createTestDb, createUser, type Db } from './harness'

let db: Db
let owner: string
let viewer: string
let stranger: string
let alpha: string
let idea: string // not formed yet

beforeAll(async () => {
  db = await createTestDb()
  owner = await createUser(db, { portfolioOwner: true })
  viewer = await createUser(db)
  stranger = await createUser(db, { portfolioOwner: true })
  alpha = await createEntity(db, owner, 'Alpha Games LLC')
  idea = await createEntity(db, owner, 'Someday Idea', { formation_status: 'not_formed', stage: 'development', entity_type: null, jurisdiction: null, formation_date: null })
  await db.admin.query(`insert into entity_memberships (user_id, entity_id, role) values ($1, $2, 'viewer')`, [viewer, alpha])
})
afterAll(async () => { await db?.close() })

const path = (entity: string, doc: string, file = 'agreement.pdf') =>
  `${entity}/${doc}/${crypto.randomUUID()}/${file}`

describe('Documents', () => {
  test('upload flow: create, store the file, record a version; versions number up and are immutable', async () => {
    await as(db, owner, async (q) => {
      const doc = (await q(`select create_document($1, 'Operating agreement', 'operating_agreement') as id`, [alpha])).rows[0].id
      for (const n of [1, 2]) {
        const p = path(alpha, doc)
        await q(`insert into storage.objects (bucket_id, name) values ('documents', $1)`, [p])
        await q(`select add_document_version($1, $2, 'agreement.pdf', 'application/pdf', $3, $4)`, [doc, p, 1000 * n, 'a'.repeat(64)])
      }
      const list = (await q('select version_no, version_count::int from document_list where id = $1', [doc])).rows[0]
      expect(list).toEqual({ version_no: 2, version_count: 2 })
      await expect(q(`savepoint s; update document_versions set file_name = 'x'`)).rejects.toThrow(/permission denied/)
      await q('rollback to savepoint s')
      await expect(q(`delete from document_versions`)).rejects.toThrow(/permission denied/)
    })
  })

  test('an EIN letter document checks off the EIN setup step', async () => {
    await as(db, owner, async (q) => {
      const doc = (await q(`select create_document($1, 'EIN letter', 'tax', true, null, null, null, 'ein_letter') as id`, [alpha])).rows[0].id
      const p = path(alpha, doc)
      await q(`insert into storage.objects (bucket_id, name) values ('documents', $1)`, [p])
      await q(`select add_document_version($1, $2, 'cp575.pdf', 'application/pdf', 1000, $3)`, [doc, p, 'b'.repeat(64)])
      expect((await q(`select doc_type from document_list where id = $1`, [doc])).rows[0].doc_type).toBe('ein_letter')
      expect((await q(`select status from tasks where entity_id = $1 and template_code = 'ein'`, [alpha])).rows[0].status).toBe('done')
    })
  })

  test('logging the articles makes a business Formed; Formation filed is gone', async () => {
    const later = await createEntity(db, owner, 'Later Co', { formation_status: 'not_formed', stage: 'formation' })
    await db.admin.query(`update legal_entities set entity_type_id = null, formation_date = null where id = $1`, [later])
    await as(db, owner, async (q) => {
      await q('savepoint s')
      await expect(q(`update legal_entities set formation_status = 'in_formation' where id = $1`, [later])).rejects.toThrow(/no_formation_filed/)
      await q('rollback to savepoint s')
      const doc = (await q(`select create_document($1, 'Articles', 'formation', false, '2026-11-02', null, null, 'articles_of_organization') as id`, [later])).rows[0].id
      expect((await q(`select formation_status from legal_entities where id = $1`, [later])).rows[0].formation_status).toBe('not_formed')
      const p = path(later, doc)
      await q(`insert into storage.objects (bucket_id, name) values ('documents', $1)`, [p])
      await q(`select add_document_version($1, $2, 'articles.pdf', 'application/pdf', 1000, $3)`, [doc, p, 'c'.repeat(64)])
      const e = (await q(`select e.formation_status, e.formation_date::text, t.code from legal_entities e
        left join entity_types t on t.id = e.entity_type_id where e.id = $1`, [later])).rows[0]
      expect(e).toEqual({ formation_status: 'formed', formation_date: '2026-11-02', code: 'llc' })
    })
  })

  test('a file path must belong to the document and business', async () => {
    await as(db, owner, async (q) => {
      const doc = (await q(`select create_document($1, 'Receipt') as id`, [alpha])).rows[0].id
      const other = (await q(`select create_document($1, 'Other') as id`, [idea])).rows[0].id
      await expect(q(`select add_document_version($1, $2, 'r.pdf', null, 10, null)`, [doc, path(idea, other)]))
        .rejects.toThrow(/does not belong/)
    })
  })

  test('storage: a stranger cannot upload into or read another business folder', async () => {
    const doc = await asCommit(db, owner, async (q) => {
      const id = (await q(`select create_document($1, 'Insurance policy', 'insurance') as id`, [alpha])).rows[0].id
      await q(`insert into storage.objects (bucket_id, name) values ('documents', $1)`, [path(alpha, id, 'policy.pdf')])
      return id as string
    })
    await expect(as(db, stranger, (q) => q(`insert into storage.objects (bucket_id, name) values ('documents', $1)`, [path(alpha, doc)])))
      .rejects.toThrow(/row-level security/)
    const seen = await as(db, stranger, async (q) => (await q(`select count(*)::int as n from storage.objects`)).rows[0].n)
    expect(seen).toBe(0)
    const seenByViewer = await as(db, viewer, async (q) => (await q(`select count(*)::int as n from storage.objects`)).rows[0].n)
    expect(seenByViewer).toBe(1)
    // A viewer can read but not upload.
    await expect(as(db, viewer, (q) => q(`insert into storage.objects (bucket_id, name) values ('documents', $1)`, [path(alpha, doc)])))
      .rejects.toThrow(/row-level security/)
  })

  test('sensitive documents are hidden from viewers, record and file', async () => {
    const doc = await asCommit(db, owner, async (q) => {
      const id = (await q(`select create_document($1, 'EIN letter', 'tax', true) as id`, [alpha])).rows[0].id
      await q(`insert into storage.objects (bucket_id, name) values ('documents', $1)`, [path(alpha, id, 'ein.pdf')])
      return id as string
    })
    await as(db, viewer, async (q) => {
      expect((await q('select count(*)::int as n from documents where id = $1', [doc])).rows[0].n).toBe(0)
      expect((await q(`select count(*)::int as n from storage.objects where name like $1`, [`%/${doc}/%`])).rows[0].n).toBe(0)
    })
  })

  test('nothing in storage is updatable or deletable from the app', async () => {
    await asCommit(db, owner, async (q) => {
      const n = (await q(`delete from storage.objects where bucket_id = 'documents'`)).rowCount
      expect(n).toBe(0)
    })
  })
})

describe('Readiness checklist', () => {
  test('every new business gets the default checklist, with no ownership item', async () => {
    await as(db, owner, async (q) => {
      const codes = (await q(`select template_code from tasks where entity_id = $1 and is_readiness order by sort_order`, [idea])).rows
        .map((r) => r.template_code)
      expect(codes).toContain('business_bank_account')
      expect(codes).toContain('business_credit_card')
      expect(codes).toContain('duns')
      expect(codes).toContain('ein')
      expect(codes.some((c: string) => c.includes('owner'))).toBe(false)
      for (const gone of ['registered_agent', 'operating_agreement', 'licenses_permits']) expect(codes).not.toContain(gone)
    })
  })

  test('adding an account or an identifier checks items off', async () => {
    await as(db, owner, async (q) => {
      await q(`insert into financial_accounts (entity_id, ownership, nickname, account_type) values ($1, 'business', 'Checking', 'checking'),
               ($1, 'business', 'Card', 'credit_card')`, [alpha])
      await q(`insert into entity_identifiers (entity_id, kind, value) values ($1, 'duns', '123456789')`, [alpha])
      const status = Object.fromEntries((await q(`select template_code, status, completed_automatically from tasks
                                                  where entity_id = $1 and is_readiness`, [alpha])).rows
        .map((r) => [r.template_code, r.status + (r.completed_automatically ? '*' : '')]))
      expect(status.business_bank_account).toBe('done*')
      expect(status.business_credit_card).toBe('done*')
      expect(status.duns).toBe('done*')
      expect(status.ein).toBe('not_started')
      const s = (await q('select total::int, done::int from readiness_summary where entity_id = $1', [alpha])).rows[0]
      expect(s.done).toBeGreaterThanOrEqual(3)
    })
  })

  test('blocked needs a reason; checklist items cannot be deleted; custom tasks can', async () => {
    await as(db, owner, async (q) => {
      await q('savepoint s')
      await expect(q(`update tasks set status = 'blocked' where entity_id = $1 and template_code = 'ein'`, [alpha]))
        .rejects.toThrow(/check/)
      await q('rollback to savepoint s')
      await q(`update tasks set status = 'blocked', blocked_reason = 'Waiting on IRS' where entity_id = $1 and template_code = 'ein'`, [alpha])
      expect((await q(`delete from tasks where entity_id = $1 and template_code = 'ein'`, [alpha])).rowCount).toBe(0)
      const t = (await q(`insert into tasks (entity_id, title) values ($1, 'Pick a game engine') returning id`, [alpha])).rows[0].id
      expect((await q(`delete from tasks where id = $1`, [t])).rowCount).toBe(1)
    })
  })

  test('marking done stamps the time; reopening clears it', async () => {
    await as(db, owner, async (q) => {
      await q(`update tasks set status = 'done' where entity_id = $1 and template_code = 'insurance'`, [alpha])
      expect((await q(`select completed_at from tasks where entity_id = $1 and template_code = 'insurance'`, [alpha])).rows[0].completed_at).not.toBeNull()
      await q(`update tasks set status = 'in_progress' where entity_id = $1 and template_code = 'insurance'`, [alpha])
      expect((await q(`select completed_at from tasks where entity_id = $1 and template_code = 'insurance'`, [alpha])).rows[0].completed_at).toBeNull()
    })
  })

  test('a stranger sees none of the checklist and a viewer cannot change it', async () => {
    expect(await as(db, stranger, async (q) => (await q('select count(*)::int as n from tasks')).rows[0].n)).toBe(0)
    await as(db, viewer, async (q) => {
      expect((await q(`update tasks set status = 'done' where entity_id = $1`, [alpha])).rowCount).toBe(0)
    })
  })
})

describe('Notifications', () => {
  test('things coming due create one notification each, only for the caller, and refresh is idempotent', async () => {
    await asCommit(db, owner, async (q) => {
      await q(`update tasks set due_date = current_date + 3 where entity_id = $1 and template_code = 'annual_report'`, [alpha])
      await q(`insert into subscriptions (entity_id, vendor, amount_minor, billing_frequency, next_renewal_date)
               values ($1, 'GitHub', 400, 'monthly', current_date + 2)`, [alpha])
      const doc = (await q(`select create_document($1, 'Business license', 'license', false, null, current_date + 20) as id`, [alpha])).rows[0].id
      void doc
      const added = (await q('select refresh_notifications() as n')).rows[0].n
      expect(added).toBe(3)
      expect((await q('select refresh_notifications() as n')).rows[0].n).toBe(0)
      const kinds = (await q('select kind from notifications order by kind')).rows.map((r) => r.kind)
      expect(kinds).toEqual(['document', 'subscription', 'task'])
      await q(`update notifications set read_at = now()`)
    })
    expect(await as(db, stranger, async (q) => {
      await q('select refresh_notifications()')
      return (await q('select count(*)::int as n from notifications')).rows[0].n
    })).toBe(0)
  })
})

describe('Receipts', () => {
  test('a receipt document attaches to an expense of the same business only', async () => {
    await as(db, owner, async (q) => {
      const fa = (await q(`insert into financial_accounts (entity_id, ownership, nickname, account_type) values ($1, 'business', 'Ops', 'checking') returning id`, [alpha])).rows[0].id
      const acct = (await q(`select id from accounts where entity_id = $1 and account_type = 'expense' order by code limit 1`, [alpha])).rows[0].id
      const detail = (await q(`select record_manual_expense($1, '2026-12-01', 1299, 'Office Depot', $2, $3, null, 'Office Depot', null, null, null, false) as id`, [fa, alpha, acct])).rows[0].id
      const doc = (await q(`select create_document($1, 'Receipt Office Depot', 'receipt') as id`, [alpha])).rows[0].id
      await q('select attach_receipt($1, $2)', [detail, doc])
      expect((await q('select receipt_document_id from expense_register where expense_detail_id = $1', [detail])).rows[0].receipt_document_id).toBe(doc)
      expect((await q(`select count(*)::int as n from document_links where target_id = $1`, [detail])).rows[0].n).toBe(1)
      const other = (await q(`select create_document($1, 'Wrong business') as id`, [idea])).rows[0].id
      await expect(q('select attach_receipt($1, $2)', [detail, other])).rejects.toThrow(/same business/)
    })
  })
})
