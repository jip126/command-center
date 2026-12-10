// Creates a throwaway Postgres database with the Supabase shim and every
// migration applied, and helpers to act as a given user.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

const root = join(import.meta.dirname, '..', '..')
const adminUrl = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres'

export type Db = {
  name: string
  admin: pg.Client
  close: () => Promise<void>
}

export async function createTestDb(): Promise<Db> {
  const name = `cc_test_${randomUUID().replaceAll('-', '').slice(0, 12)}`
  const bootstrap = new pg.Client({ connectionString: adminUrl })
  await bootstrap.connect()
  await bootstrap.query(`create database ${name}`)
  await bootstrap.end()

  const url = new URL(adminUrl)
  url.pathname = `/${name}`
  const admin = new pg.Client({ connectionString: url.toString() })
  await admin.connect()
  await admin.query('set client_min_messages = warning')
  await admin.query(readFileSync(join(root, 'tests/db/supabase-shim.sql'), 'utf8'))
  const dir = join(root, 'supabase/migrations')
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    try {
      await admin.query(readFileSync(join(dir, file), 'utf8'))
    } catch (err) {
      throw new Error(`Migration ${file} failed: ${(err as Error).message}`)
    }
  }

  return {
    name,
    admin,
    close: async () => {
      await admin.end()
      const c = new pg.Client({ connectionString: adminUrl })
      await c.connect()
      await c.query(`drop database if exists ${name} with (force)`)
      await c.end()
    },
  }
}

export async function createUser(db: Db, opts: { portfolioOwner?: boolean } = {}): Promise<string> {
  const id = randomUUID()
  await db.admin.query('insert into auth.users (id, email) values ($1, $2)', [id, `${id}@test.local`])
  if (opts.portfolioOwner) {
    await db.admin.query('insert into public.portfolio_owners (user_id) values ($1)', [id])
  }
  return id
}

type Role = 'authenticated' | 'anon'

/**
 * Runs fn inside a transaction as the given user, the way PostgREST does:
 * switches to the API role and sets the JWT claims. Rolls back afterwards
 * unless commit is true.
 */
export async function as<T>(
  db: Db,
  user: string | null,
  fn: (q: (sql: string, params?: unknown[]) => Promise<pg.QueryResult>) => Promise<T>,
  opts: { aal?: 'aal1' | 'aal2'; role?: Role; commit?: boolean } = {},
): Promise<T> {
  const role = opts.role ?? (user ? 'authenticated' : 'anon')
  const claims = user ? { sub: user, role, aal: opts.aal ?? 'aal2' } : { role }
  await db.admin.query('begin')
  try {
    await db.admin.query(`set local role ${role}`)
    await db.admin.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)])
    const result = await fn((sql, params) => db.admin.query(sql, params))
    await db.admin.query(opts.commit ? 'commit' : 'rollback')
    return result
  } catch (err) {
    await db.admin.query('rollback')
    throw err
  }
}

/** Same as `as` but commits. */
export const asCommit = <T>(
  db: Db,
  user: string | null,
  fn: (q: (sql: string, params?: unknown[]) => Promise<pg.QueryResult>) => Promise<T>,
  opts: { aal?: 'aal1' | 'aal2' } = {},
) => as(db, user, fn, { ...opts, commit: true })

export async function createEntity(db: Db, owner: string, name: string, extra: Record<string, unknown> = {}) {
  return asCommit(db, owner, async (q) => {
    const r = await q(
      `select public.create_legal_entity($1, $2::public.business_stage, $3::public.formation_status, $4, $5, $6) as id`,
      [
        name,
        extra.stage ?? 'development',
        extra.formation_status ?? 'formed',
        extra.entity_type ?? 'llc',
        extra.jurisdiction ?? 'FL',
        extra.formation_date ?? '2026-01-15',
      ],
    )
    return r.rows[0].id as string
  })
}
