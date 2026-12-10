# Command Center

A private web app for managing a portfolio of businesses: legal entities,
ownership, per-entity double-entry ledgers, spending, documents,
administrative blockers and accountant-ready exports.

Stack: React, TypeScript and Vite on Netlify Free; Supabase Free for Postgres,
Auth, private Storage and Edge Functions. No paid services.

The approved architecture and Phase 1 plan is in the project's planning
document. A short summary of the moving parts is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Develop

```sh
npm install
npm run dev          # app shell at http://localhost:5173
npm test             # unit tests and database tests
```

Database tests need a local PostgreSQL 16. They create a throwaway database
per test file, apply `tests/db/supabase-shim.sql` (a minimal stand-in for
Supabase's `auth` schema and API roles) and every migration, then act as
different users the same way the Supabase API does.

```sh
# default: postgres://postgres:postgres@localhost:5432/postgres
export TEST_DATABASE_URL=postgres://user:pass@host:5432/postgres
npm run test:db
```

## Layout

| Path | Contents |
| --- | --- |
| `supabase/migrations/` | Numbered SQL migrations: tables, triggers, RLS policies |
| `tests/db/` | Database tests: isolation, ownership, ledger integrity |
| `src/lib/` | Shared logic such as exact money arithmetic |
| `src/app/`, `src/pages/` | App shell, navigation and screens |
| `scripts/` | Build checks |

## Rules

- Money is integer cents (`bigint`). No floating point anywhere in financial math.
- Posted journal entries are never edited or deleted; corrections are reversing entries.
- Every table with business data has RLS keyed on the entity, and requires an MFA session.
- The browser only ever holds the public anon key. Secrets live in Edge Function secrets.
- Nothing is deployed to production or connected to a bank without the owner's explicit approval.
