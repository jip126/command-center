# Architecture summary

## Data layers

1. **Source transactions**: what a bank, a CSV or a person said happened (M4).
2. **Journal entries**: each legal entity's own double-entry ledger.
3. **Management allocations**: how shared costs are viewed across entities and products (M4).

Each layer points to the one below it, so nothing is counted twice.

## Entities and ownership

- `parties` holds every person or company. A legal entity shares its id with its party row, so companies can own companies.
- `legal_entities` holds legal identity, formation status (including not formed), stage, fiscal year end and reporting basis.
- `entity_tax_profiles` holds tax classification separately from entity type, with effective dates.
- `ownership_interests` are dated links from a party to an entity. Rows are append-only: an ownership change closes one row and opens another. A trigger rejects ownership cycles.
- Every new business is recorded as 100% owned by the user who added it (`create_legal_entity`), so there is no ownership screen to maintain. The history model stays for a future holding company or successor owner.
- A future holding company is just another legal entity; existing LLCs get a new ownership row pointing to it and keep all their records.

## Ledger rules (enforced in Postgres)

- `journal_lines` carry `debit_minor` or `credit_minor` (bigint cents), never both.
- Line, entry and account must belong to the same entity (composite foreign keys).
- Entries are created as drafts and posted with `post_journal_entry()`, which requires two or more lines, equal debits and credits, a single currency and an open period.
- Posted entries and their lines cannot be updated or deleted by anyone; `reverse_journal_entry()` creates the linked mirror entry, once.
- Owners close and reopen monthly periods with `set_period_status()`; both are audited.
- `trial_balance` and `ledger_lines` are `security_invoker` views, so they obey RLS.

## Authorization

- `entity_memberships(user_id, entity_id, role)` with roles viewer < employee < partner < accountant < owner.
- `has_entity_role(entity, min_role)` is the single check used by every policy, and it also requires `aal2` (an MFA session).
- Only users in `portfolio_owners` can create entities, through `create_legal_entity()`, which also grants them the owner membership.
- EINs and other identifiers are readable only by accountants and owners.
- `audit_log` is written by triggers only. No API role can insert, update or delete it.

## Milestones

| Milestone | Status |
| --- | --- |
| M0 Scaffold, CI, test harness | Done |
| M1 Entities, ownership, RLS, audit | Done |
| M2 Ledger core | Done |
| M3 Live backend and app shell | Done |
| M4 Spending, imports, allocations, subscriptions | Done |
| M5 Documents, readiness checklist, notifications | Done |
| M6 Reports and CPA export | Done |
| M7 Backups and restore | Planned |

## Reports and CPA export (M6)

Reports are pure functions over `account_activity()` (opening, period and
closing balances per account, amounts as text so the browser reads them into
BigInt). One table model renders to screen, CSV (formula-safe), Excel (a small
built-in .xlsx writer; ExcelJS was dropped because its dependencies carry known
vulnerabilities) and PDF (pdfmake with the built-in Helvetica font, loaded only
on demand). The CPA package is a ZIP built in the browser with fflate; the EIN
is only read from the database when the user ticks it, and every export is
logged in `cpa_exports`.

## Documents (M5)

Files live in the private `documents` Storage bucket at
`<entity>/<document>/<version uuid>/<file name>`. Storage policies allow reading
when the user can read the document (sensitive ones need accountant or above) and
uploading only into a document they can write; there are no update or delete
policies, so stored files are immutable from the app. Downloads use 60-second
signed URLs. Readiness items check themselves off from evidence: a business
checking/savings account, a credit card, a payment processor account, an EIN or
DUNS identifier, or an uploaded operating agreement. Notifications are generated
on demand by `refresh_notifications()` when the app loads, so no scheduled job is
needed.

## Readiness checklist templates (M5)

Each new business gets a default set of maturation items, each with an
applicability and completion status, editable per business:
formation filing, EIN, DUNS number, operating agreement, registered agent,
business bank account, business credit card, payment processor account,
developer and store accounts (Apple, Google), required licenses and permits,
insurance, and state tax registrations. A DUNS number is stored as an
entity identifier alongside the EIN.
