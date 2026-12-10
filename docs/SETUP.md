# Setup record

| Item | Value |
| --- | --- |
| Supabase project | `bmpjvksplpxjojjbharh` (Free plan) |
| Netlify site | `pattinholdings` (Free plan) |
| Production branch | `main`: deploys cost Netlify credits, so it is updated only at milestones |
| Working branch | `dev`: branch deploys at `https://dev--pattinholdings.netlify.app`, not metered |

## Applying database changes

Until a migration workflow is added, new migrations are applied by pasting
them into Supabase > SQL Editor in order, each in a fresh query tab.

## Live security check

`tests/live/rls-check.sql` can be pasted into the SQL Editor at any time.
It acts as two throwaway users inside a transaction, checks isolation, MFA
gating, ledger integrity and audit-log protection, then rolls back.
