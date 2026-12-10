# Setup record

| Item | Value |
| --- | --- |
| Supabase project | `bmpjvksplpxjojjbharh` (Free plan) |
| Netlify site | `pattinholdings` (Free plan) |
| Production branch | `main`: deploys cost Netlify credits, so it is updated only at milestones |
| Working branch | `dev`: branch deploys at `https://dev--pattinholdings.netlify.app`, not metered |

## Applying database changes

Migrations in `supabase/migrations/` are applied automatically by the
`migrate` job in `.github/workflows/ci.yml` after all tests pass on a push to
`dev` or `main`. It uses one repository secret, `SUPABASE_DB_URL`: the
Session pooler connection string from Supabase > Connect, with the database
password filled in. Migrations that delete or rewrite data are never pushed
without the owner's approval.

## Live security check

`tests/live/rls-check.sql` can be pasted into the SQL Editor at any time.
It acts as two throwaway users inside a transaction, checks isolation, MFA
gating, ledger integrity and audit-log protection, then rolls back.
