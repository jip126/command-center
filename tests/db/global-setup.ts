// Creates the cluster-wide Supabase API roles once, before test files run in parallel.
import pg from 'pg'
import { adminUrl } from './config'

export default async function setup() {
  const c = new pg.Client({ connectionString: adminUrl })
  await c.connect()
  for (const role of ['anon', 'authenticated', 'service_role']) {
    const exists = await c.query('select 1 from pg_roles where rolname = $1', [role])
    if (exists.rowCount === 0) await c.query(`create role ${role} nologin noinherit`)
  }
  await c.query('alter role service_role bypassrls')
  await c.end()
}
