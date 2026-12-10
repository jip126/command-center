-- M4: financial accounts, source transactions, expense posting, transfers,
-- owner-paid and intercompany costs, management allocations, subscriptions
-- and budgets.
--
-- Three layers stay separate:
--   source_transactions  what a bank, a CSV or a person said happened
--   journal entries      each entity's legal ledger (posted by functions below)
--   allocations          management view of shared costs (never touches the ledger)

-- ---------------------------------------------------------------------------
-- Financial accounts
-- ---------------------------------------------------------------------------
create table public.financial_accounts (
  id uuid primary key default gen_random_uuid(),
  -- Business accounts belong to an entity; personal accounts have no entity.
  entity_id uuid references public.legal_entities (id) on delete restrict,
  ownership text not null check (ownership in ('business', 'personal')),
  institution text,
  nickname text not null,
  account_type text not null check (account_type in (
    'checking', 'savings', 'credit_card', 'loan', 'cash', 'payment_processor', 'other'
  )),
  mask text check (mask is null or mask ~ '^[0-9]{2,4}$'),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  -- The entity's ledger account this financial account posts to.
  ledger_account_id uuid references public.accounts (id),
  current_balance_minor bigint,
  balance_as_of date,
  connection_status text not null default 'manual' check (connection_status in (
    'manual', 'csv', 'plaid_active', 'plaid_needs_reauth', 'plaid_disconnected'
  )),
  csv_mapping jsonb,
  is_active boolean not null default true,
  notes text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((ownership = 'business') = (entity_id is not null))
);

create or replace function private.check_financial_account()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.ledger_account_id is not null and not exists (
       select 1 from public.accounts a
        where a.id = new.ledger_account_id and a.entity_id = new.entity_id
          and a.account_type in ('asset', 'liability')) then
    raise exception 'The ledger account must be an asset or liability account of the same entity'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger financial_accounts_check before insert or update on public.financial_accounts
  for each row execute function private.check_financial_account();
create trigger financial_accounts_touch before update on public.financial_accounts
  for each row execute function private.touch_updated_at();

-- Creates a dedicated ledger account for a new business financial account.
create or replace function private.create_ledger_account_for_financial_account()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  sub text;
  typ public.account_type;
  base int;
  next_code text;
begin
  if new.entity_id is null or new.ledger_account_id is not null then
    return new;
  end if;
  sub := case new.account_type
           when 'credit_card' then 'credit_card'
           when 'loan' then 'loan_payable'
           when 'cash' then 'cash'
           when 'payment_processor' then 'payment_processor'
           when 'other' then 'other_asset'
           else 'bank' end;
  select account_type into typ from public.account_subtypes where code = sub;
  base := case sub when 'credit_card' then 2010 when 'loan_payable' then 2410 when 'payment_processor' then 1110
                   when 'cash' then 1060 when 'other_asset' then 1910 else 1010 end;
  select (coalesce(max(code::int) + 1, base))::text into next_code
    from public.accounts
   where entity_id = new.entity_id and code ~ '^[0-9]+$' and code::int between base and base + 88;
  insert into public.accounts (entity_id, code, name, account_type, subtype, currency)
  values (new.entity_id, next_code,
          new.nickname || coalesce(' ··' || new.mask, ''), typ, sub, new.currency)
  returning id into new.ledger_account_id;
  return new;
end $$;

create trigger financial_accounts_ledger before insert on public.financial_accounts
  for each row execute function private.create_ledger_account_for_financial_account();

create or replace function public.can_access_financial_account(fa uuid, min_role public.membership_role)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.financial_accounts f
     where f.id = fa
       and ((f.entity_id is not null and public.has_entity_role(f.entity_id, min_role))
            or (f.entity_id is null and f.created_by = auth.uid() and private.is_mfa_session()))
  )
$$;

-- ---------------------------------------------------------------------------
-- Source transactions and imports
-- ---------------------------------------------------------------------------
create table public.import_batches (
  id uuid primary key default gen_random_uuid(),
  financial_account_id uuid not null references public.financial_accounts (id) on delete restrict,
  source text not null check (source in ('csv', 'plaid', 'manual')),
  file_name text,
  file_sha256 text,
  row_count int not null default 0,
  imported_count int not null default 0,
  duplicate_count int not null default 0,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);

create table public.source_transactions (
  id uuid primary key default gen_random_uuid(),
  financial_account_id uuid not null references public.financial_accounts (id) on delete restrict,
  -- Copied from the financial account for fast entity-scoped queries (kept in sync by trigger).
  entity_id uuid references public.legal_entities (id),
  source text not null check (source in ('manual', 'csv', 'plaid')),
  import_batch_id uuid references public.import_batches (id),
  transaction_date date not null,
  -- Signed from the account's point of view: negative is money out.
  amount_minor bigint not null check (amount_minor <> 0),
  currency char(3) not null default 'USD',
  description text not null default '',
  payee text,
  external_id text,
  fingerprint text not null,
  occurrence int not null default 1 check (occurrence > 0),
  status text not null default 'posted' check (status in ('pending', 'posted')),
  pending_transaction_id uuid references public.source_transactions (id),
  review_status text not null default 'unreviewed' check (review_status in ('unreviewed', 'reviewed', 'ignored')),
  kind text check (kind in (
    'expense', 'income', 'transfer', 'card_payment', 'owner_contribution', 'owner_distribution', 'refund', 'other'
  )),
  transfer_pair_id uuid,
  subscription_id uuid,
  removed_at timestamptz,
  notes text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create unique index source_transactions_external_idx
  on public.source_transactions (financial_account_id, external_id) where external_id is not null;
-- Duplicate detection: the same date, amount and description in the same account,
-- counting identical rows within one file (two real $0.99 charges on one day stay two rows).
create unique index source_transactions_fingerprint_idx
  on public.source_transactions (financial_account_id, fingerprint, occurrence);
create index source_transactions_entity_date_idx on public.source_transactions (entity_id, transaction_date);
create index source_transactions_review_idx on public.source_transactions (review_status) where review_status = 'unreviewed';

create or replace function private.source_transaction_defaults()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  select f.entity_id into new.entity_id from public.financial_accounts f where f.id = new.financial_account_id;
  return new;
end $$;

create trigger source_transactions_defaults before insert or update of financial_account_id on public.source_transactions
  for each row execute function private.source_transaction_defaults();

create or replace function public.transaction_fingerprint(p_date date, p_amount bigint, p_description text)
returns text language sql immutable as $$
  select md5(p_date::text || '|' || p_amount::text || '|' ||
             lower(regexp_replace(coalesce(p_description, ''), '\s+', ' ', 'g')))
$$;

-- Imports rows into one account. Rows: [{date, amount_minor, description, payee?, external_id?}].
-- Returns counts. Re-importing the same rows inserts nothing.
create or replace function public.import_transactions(p_account uuid, p_rows jsonb, p_file_name text default null,
                                                      p_file_sha256 text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  batch uuid;
  total int;
  inserted int;
begin
  if not public.can_access_financial_account(p_account, 'accountant') then
    raise exception 'Financial account not found or not accessible' using errcode = 'insufficient_privilege';
  end if;
  if jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Rows must be a JSON array';
  end if;

  insert into public.import_batches (financial_account_id, source, file_name, file_sha256)
  values (p_account, 'csv', p_file_name, p_file_sha256) returning id into batch;

  with parsed as (
    select (r ->> 'date')::date as d,
           (r ->> 'amount_minor')::bigint as amt,
           coalesce(r ->> 'description', '') as descr,
           nullif(r ->> 'payee', '') as payee,
           nullif(r ->> 'external_id', '') as ext,
           ord
      from jsonb_array_elements(p_rows) with ordinality as t(r, ord)
  ), fp as (
    select *, public.transaction_fingerprint(d, amt, descr) as fpr
      from parsed where amt <> 0
  ), numbered as (
    select *, row_number() over (partition by fpr order by ord) as occ from fp
  ), ins as (
    insert into public.source_transactions (financial_account_id, source, import_batch_id, transaction_date,
                                            amount_minor, description, payee, external_id, fingerprint, occurrence)
    select p_account, 'csv', batch, d, amt, descr, payee, ext, fpr, occ from numbered
    on conflict do nothing
    returning 1
  )
  select (select count(*) from parsed), (select count(*) from ins) into total, inserted;

  update public.import_batches
     set row_count = total, imported_count = inserted, duplicate_count = total - inserted
   where id = batch;
  update public.financial_accounts set connection_status = 'csv'
   where id = p_account and connection_status = 'manual';

  return jsonb_build_object('batch_id', batch, 'rows', total, 'imported', inserted, 'duplicates', total - inserted);
end $$;

-- ---------------------------------------------------------------------------
-- Expense categorization and posting
-- ---------------------------------------------------------------------------
create table public.expense_details (
  id uuid primary key default gen_random_uuid(),
  source_transaction_id uuid not null references public.source_transactions (id) on delete restrict,
  -- The entity whose cost this is (may differ from the payer).
  entity_id uuid not null references public.legal_entities (id),
  expense_account_id uuid not null references public.accounts (id),
  product_id uuid references public.products (id),
  vendor text,
  paid_by text not null check (paid_by in ('entity_account', 'owner_personal', 'other_entity')),
  owner_treatment text check (owner_treatment in ('contribution', 'due_to_owner')),
  tax_label text, -- free text for the CPA; the app never decides tax treatment
  is_recurring boolean not null default false,
  receipt_document_id uuid, -- linked to documents in M5
  notes text,
  journal_entry_ids uuid[] not null,
  status text not null default 'posted' check (status in ('posted', 'voided')),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create unique index expense_details_one_posted on public.expense_details (source_transaction_id) where status = 'posted';
create index expense_details_entity_idx on public.expense_details (entity_id);

-- First active account of a subtype in an entity.
create or replace function private.account_by_subtype(p_entity uuid, p_subtype text)
returns uuid language sql stable security definer set search_path = '' as $$
  select id from public.accounts
   where entity_id = p_entity and subtype = p_subtype and is_active
   order by code limit 1
$$;

-- Adds a two-line entry and posts it.
create or replace function private.post_two_line_entry(p_entity uuid, p_date date, p_memo text, p_source_type text,
  p_source uuid, p_debit_account uuid, p_credit_account uuid, p_amount bigint, p_product uuid,
  p_counterparty uuid, p_group uuid)
returns uuid language plpgsql set search_path = '' as $$
declare e uuid;
begin
  insert into public.journal_entries (entity_id, entry_date, memo, source_type, source_id, intercompany_group_id)
  values (p_entity, p_date, p_memo, p_source_type, p_source, p_group) returning id into e;
  insert into public.journal_lines (entry_id, entity_id, line_no, account_id, debit_minor, product_id, counterparty_entity_id)
  values (e, p_entity, 1, p_debit_account, p_amount, p_product, p_counterparty);
  insert into public.journal_lines (entry_id, entity_id, line_no, account_id, credit_minor, counterparty_entity_id)
  values (e, p_entity, 2, p_credit_account, p_amount, p_counterparty);
  perform public.post_journal_entry(e);
  return e;
end $$;

-- Categorizes a source transaction as an expense of p_entity and posts the
-- ledger entries. A positive amount (money in) is treated as a refund of that
-- expense category. Who paid decides the entries:
--   the entity's own account   expense against that account
--   the owner's personal card  expense against owner contribution or due to owner (owner chooses)
--   another entity's account   linked intercompany entries in both ledgers
create or replace function public.post_expense(
  p_transaction uuid,
  p_entity uuid,
  p_expense_account uuid,
  p_product uuid default null,
  p_vendor text default null,
  p_owner_treatment text default null,
  p_tax_label text default null,
  p_notes text default null,
  p_is_recurring boolean default false
)
-- Security definer because expense_details is written only here; every access
-- is checked explicitly below.
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  t public.source_transactions;
  fa public.financial_accounts;
  amt bigint;
  refund boolean;
  memo text;
  entries uuid[] := '{}';
  grp uuid;
  funding uuid;
  payer_side uuid;
  paid_by text;
  detail uuid;
begin
  select * into t from public.source_transactions where id = p_transaction;
  if t.id is null or not public.can_access_financial_account(t.financial_account_id, 'accountant') then
    raise exception 'Transaction not found or not accessible' using errcode = 'no_data_found';
  end if;
  if t.removed_at is not null then
    raise exception 'This transaction was removed by its source' using errcode = 'check_violation';
  end if;
  if t.status = 'pending' then
    raise exception 'Pending transactions are posted once they settle' using errcode = 'check_violation';
  end if;
  if t.kind is not null and t.kind not in ('expense', 'refund') then
    raise exception 'This transaction is already marked as %', t.kind using errcode = 'check_violation';
  end if;
  if not public.has_entity_role(p_entity, 'accountant') then
    raise exception 'You cannot post to this entity' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.accounts where id = p_expense_account and entity_id = p_entity
                 and account_type = 'expense') then
    raise exception 'Choose an expense account of this entity' using errcode = 'check_violation';
  end if;
  if p_product is not null and not exists (select 1 from public.products where id = p_product and entity_id = p_entity) then
    raise exception 'The product belongs to a different entity' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.expense_details where source_transaction_id = t.id and status = 'posted') then
    raise exception 'This transaction is already posted as an expense' using errcode = 'unique_violation';
  end if;

  select * into fa from public.financial_accounts where id = t.financial_account_id;
  refund := t.amount_minor > 0;
  amt := abs(t.amount_minor);
  memo := coalesce(nullif(p_vendor, ''), nullif(t.payee, ''), t.description);

  if fa.entity_id = p_entity then
    paid_by := 'entity_account';
    funding := fa.ledger_account_id;
  elsif fa.entity_id is null then
    paid_by := 'owner_personal';
    if p_owner_treatment is null then
      raise exception 'Choose whether the owner''s payment is a contribution or an amount due to the owner'
        using errcode = 'check_violation';
    end if;
    funding := private.account_by_subtype(p_entity,
                 case p_owner_treatment when 'contribution' then 'owner_contribution' else 'due_to_owner' end);
  else
    paid_by := 'other_entity';
    if not public.has_entity_role(fa.entity_id, 'accountant') then
      raise exception 'You cannot post to the paying entity' using errcode = 'insufficient_privilege';
    end if;
    grp := gen_random_uuid();
    funding := private.account_by_subtype(p_entity, 'intercompany_payable');
    payer_side := private.account_by_subtype(fa.entity_id, 'intercompany_receivable');
    if funding is null or payer_side is null then
      raise exception 'Both entities need intercompany accounts' using errcode = 'check_violation';
    end if;
  end if;

  if funding is null then
    raise exception 'No ledger account is set up for this payment' using errcode = 'check_violation';
  end if;

  -- The bearing entity's entry.
  if refund then
    entries := entries || private.post_two_line_entry(p_entity, t.transaction_date, 'Refund: ' || memo, 'expense', t.id,
                 funding, p_expense_account, amt, null, case when grp is null then null else fa.entity_id end, grp);
  else
    entries := entries || private.post_two_line_entry(p_entity, t.transaction_date, memo, 'expense', t.id,
                 p_expense_account, funding, amt, p_product, case when grp is null then null else fa.entity_id end, grp);
  end if;

  -- The paying entity's side of an intercompany payment.
  if grp is not null then
    if refund then
      entries := entries || private.post_two_line_entry(fa.entity_id, t.transaction_date, 'Refund for related entity: ' || memo,
                   'intercompany', t.id, fa.ledger_account_id, payer_side, amt, null, p_entity, grp);
    else
      entries := entries || private.post_two_line_entry(fa.entity_id, t.transaction_date, 'Paid for related entity: ' || memo,
                   'intercompany', t.id, payer_side, fa.ledger_account_id, amt, null, p_entity, grp);
    end if;
  end if;

  insert into public.expense_details (source_transaction_id, entity_id, expense_account_id, product_id, vendor, paid_by,
                                      owner_treatment, tax_label, is_recurring, notes, journal_entry_ids)
  values (t.id, p_entity, p_expense_account, p_product, nullif(p_vendor, ''), paid_by,
          case when paid_by = 'owner_personal' then p_owner_treatment end, p_tax_label, p_is_recurring, p_notes, entries)
  returning id into detail;

  update public.source_transactions
     set kind = case when refund then 'refund' else 'expense' end, review_status = 'reviewed'
   where id = t.id;
  return detail;
end $$;

-- Reverses the ledger entries of a posted expense so it can be recategorized.
create or replace function public.void_expense(p_detail uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  d public.expense_details;
  e uuid;
begin
  select * into d from public.expense_details where id = p_detail and status = 'posted';
  if d.id is null or exists (
       select 1 from public.journal_entries j
        where j.id = any (d.journal_entry_ids) and not public.has_entity_role(j.entity_id, 'accountant')) then
    raise exception 'Posted expense not found or not accessible' using errcode = 'no_data_found';
  end if;
  foreach e in array d.journal_entry_ids loop
    perform public.reverse_journal_entry(e, null, 'Void: ' || coalesce(p_reason, 'recategorized'));
  end loop;
  update public.expense_details set status = 'voided' where id = d.id;
  update public.source_transactions set kind = null, review_status = 'unreviewed' where id = d.source_transaction_id;
end $$;

-- One-step manual expense: records the transaction, then posts it.
create or replace function public.record_manual_expense(
  p_account uuid, p_date date, p_amount_minor bigint, p_description text,
  p_entity uuid, p_expense_account uuid, p_product uuid default null, p_vendor text default null,
  p_owner_treatment text default null, p_tax_label text default null, p_notes text default null,
  p_is_recurring boolean default false
)
returns uuid language plpgsql set search_path = '' as $$
declare
  t uuid;
  occ int;
  fpr text;
begin
  if p_amount_minor <= 0 then
    raise exception 'Enter the amount spent as a positive number' using errcode = 'check_violation';
  end if;
  if not public.can_access_financial_account(p_account, 'accountant') then
    raise exception 'Financial account not found or not accessible' using errcode = 'insufficient_privilege';
  end if;
  fpr := public.transaction_fingerprint(p_date, -p_amount_minor, p_description);
  -- A manual entry is deliberate, so an identical earlier entry gets the next occurrence number.
  select coalesce(max(occurrence), 0) + 1 into occ from public.source_transactions
   where financial_account_id = p_account and fingerprint = fpr;
  insert into public.source_transactions (financial_account_id, source, transaction_date, amount_minor, description,
                                          payee, fingerprint, occurrence, review_status)
  values (p_account, 'manual', p_date, -p_amount_minor, coalesce(p_description, ''), p_vendor, fpr, occ, 'reviewed')
  returning id into t;
  return public.post_expense(t, p_entity, p_expense_account, p_product, p_vendor, p_owner_treatment,
                             p_tax_label, p_notes, p_is_recurring);
end $$;

-- ---------------------------------------------------------------------------
-- Transfers, card payments and owner equity movements
-- ---------------------------------------------------------------------------
-- Links money leaving one account with money arriving in another. Neither side
-- is ever an expense. Same entity: a transfer (or card payment). Personal to
-- business: an owner contribution. Business to personal: an owner distribution.
create or replace function public.post_transfer(p_out uuid, p_in uuid)
returns uuid language plpgsql set search_path = '' as $$
declare
  o public.source_transactions;
  i public.source_transactions;
  fo public.financial_accounts;
  fi public.financial_accounts;
  pair uuid := gen_random_uuid();
  entry uuid;
  k text;
begin
  select * into o from public.source_transactions where id = p_out;
  select * into i from public.source_transactions where id = p_in;
  if o.id is null or i.id is null then
    raise exception 'Transaction not found or not accessible' using errcode = 'no_data_found';
  end if;
  if o.amount_minor >= 0 or i.amount_minor <= 0 or o.amount_minor <> -i.amount_minor then
    raise exception 'A transfer needs one outgoing and one incoming transaction of the same amount'
      using errcode = 'check_violation';
  end if;
  if o.kind is not null or i.kind is not null then
    raise exception 'One of these transactions is already categorized' using errcode = 'check_violation';
  end if;
  select * into fo from public.financial_accounts where id = o.financial_account_id;
  select * into fi from public.financial_accounts where id = i.financial_account_id;
  if fo.id = fi.id then
    raise exception 'Both sides are in the same account' using errcode = 'check_violation';
  end if;

  if fo.entity_id is not null and fo.entity_id = fi.entity_id then
    k := case when fi.account_type = 'credit_card' then 'card_payment' else 'transfer' end;
    if not public.has_entity_role(fo.entity_id, 'accountant') then
      raise exception 'You cannot post to this entity' using errcode = 'insufficient_privilege';
    end if;
    entry := private.post_two_line_entry(fo.entity_id, i.transaction_date,
               case k when 'card_payment' then 'Card payment: ' else 'Transfer: ' end || fo.nickname || ' to ' || fi.nickname,
               'transfer', i.id, fi.ledger_account_id, fo.ledger_account_id, i.amount_minor, null, null, null);
    update public.source_transactions set kind = k, review_status = 'reviewed', transfer_pair_id = pair
     where id in (o.id, i.id);
  elsif fo.entity_id is null and fi.entity_id is not null then
    entry := public.post_owner_equity(i.id, 'owner_contribution');
    update public.source_transactions set kind = 'owner_contribution', review_status = 'reviewed', transfer_pair_id = pair
     where id in (o.id, i.id);
  elsif fo.entity_id is not null and fi.entity_id is null then
    entry := public.post_owner_equity(o.id, 'owner_distribution');
    update public.source_transactions set kind = 'owner_distribution', review_status = 'reviewed', transfer_pair_id = pair
     where id in (o.id, i.id);
  elsif fo.entity_id is null and fi.entity_id is null then
    -- Between two personal accounts: not business activity at all.
    update public.source_transactions set kind = 'transfer', review_status = 'ignored', transfer_pair_id = pair
     where id in (o.id, i.id);
  else
    raise exception 'Transfers between two different entities are recorded as intercompany loans or payments, not transfers'
      using errcode = 'check_violation';
  end if;
  return entry;
end $$;

-- One-sided owner money movement on a business account.
create or replace function public.post_owner_equity(p_transaction uuid, p_kind text)
returns uuid language plpgsql set search_path = '' as $$
declare
  t public.source_transactions;
  fa public.financial_accounts;
  entry uuid;
begin
  select * into t from public.source_transactions where id = p_transaction;
  select * into fa from public.financial_accounts where id = t.financial_account_id;
  if t.id is null or fa.entity_id is null then
    raise exception 'Choose a transaction on a business account' using errcode = 'check_violation';
  end if;
  if not public.has_entity_role(fa.entity_id, 'accountant') then
    raise exception 'You cannot post to this entity' using errcode = 'insufficient_privilege';
  end if;
  if p_kind = 'owner_contribution' and t.amount_minor > 0 then
    entry := private.post_two_line_entry(fa.entity_id, t.transaction_date, 'Owner contribution', 'owner_equity', t.id,
               fa.ledger_account_id, private.account_by_subtype(fa.entity_id, 'owner_contribution'), t.amount_minor,
               null, null, null);
  elsif p_kind = 'owner_distribution' and t.amount_minor < 0 then
    entry := private.post_two_line_entry(fa.entity_id, t.transaction_date, 'Owner distribution', 'owner_equity', t.id,
               private.account_by_subtype(fa.entity_id, 'owner_distribution'), fa.ledger_account_id, -t.amount_minor,
               null, null, null);
  else
    raise exception 'A contribution is money in; a distribution is money out' using errcode = 'check_violation';
  end if;
  update public.source_transactions set kind = p_kind, review_status = 'reviewed' where id = t.id and kind is null;
  return entry;
end $$;

-- Likely transfer pairs: equal and opposite amounts within 5 days in two different accounts.
create view public.transfer_candidates with (security_invoker = true) as
select o.id as out_id, i.id as in_id, o.financial_account_id as out_account_id, i.financial_account_id as in_account_id,
       o.transaction_date as out_date, i.transaction_date as in_date, i.amount_minor
  from public.source_transactions o
  join public.source_transactions i
    on i.amount_minor = -o.amount_minor
   and i.financial_account_id <> o.financial_account_id
   and abs(i.transaction_date - o.transaction_date) <= 5
 where o.amount_minor < 0 and o.kind is null and i.kind is null
   and o.removed_at is null and i.removed_at is null
   and o.status = 'posted' and i.status = 'posted';

-- ---------------------------------------------------------------------------
-- Subscriptions
-- ---------------------------------------------------------------------------
create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id),
  vendor text not null,
  service text,
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null default 'USD',
  billing_frequency text not null check (billing_frequency in ('weekly', 'monthly', 'quarterly', 'annual', 'other')),
  next_renewal_date date,
  paying_financial_account_id uuid references public.financial_accounts (id),
  product_id uuid references public.products (id),
  expense_account_id uuid references public.accounts (id),
  status text not null default 'active' check (status in ('trial', 'active', 'paused', 'cancelled')),
  started_on date,
  cancelled_on date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger subscriptions_touch before update on public.subscriptions
  for each row execute function private.touch_updated_at();

alter table public.source_transactions
  add constraint source_transactions_subscription_fk foreign key (subscription_id) references public.subscriptions (id);

-- ---------------------------------------------------------------------------
-- Management allocations (never touch the ledger)
-- ---------------------------------------------------------------------------
create table public.allocation_sets (
  id uuid primary key default gen_random_uuid(),
  source_transaction_id uuid references public.source_transactions (id),
  subscription_id uuid references public.subscriptions (id),
  method text not null check (method in ('equal', 'percentage', 'fixed', 'usage')),
  total_minor bigint not null check (total_minor > 0),
  notes text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  check ((source_transaction_id is null) <> (subscription_id is null))
);
create unique index allocation_sets_txn_idx on public.allocation_sets (source_transaction_id) where source_transaction_id is not null;
create unique index allocation_sets_sub_idx on public.allocation_sets (subscription_id) where subscription_id is not null;

create table public.allocation_lines (
  id uuid primary key default gen_random_uuid(),
  allocation_set_id uuid not null references public.allocation_sets (id) on delete cascade,
  entity_id uuid not null references public.legal_entities (id),
  product_id uuid references public.products (id),
  amount_minor bigint not null check (amount_minor >= 0),
  weight numeric(12, 4), -- percentage or usage units, for reference
  unique (allocation_set_id, entity_id, product_id)
);

-- Allocations must add up exactly: checked at commit so lines can be replaced in one transaction.
create or replace function private.check_allocation_total()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  sid uuid;
  s public.allocation_sets;
  lines_total bigint;
  source_total bigint;
begin
  if tg_table_name = 'allocation_sets' then
    sid := new.id;
  elsif tg_op = 'DELETE' then
    sid := old.allocation_set_id;
  else
    sid := new.allocation_set_id;
  end if;
  select * into s from public.allocation_sets where id = sid;
  if s.id is null then return null; end if; -- set deleted
  select coalesce(sum(amount_minor), 0) into lines_total from public.allocation_lines where allocation_set_id = sid;
  if lines_total <> s.total_minor then
    raise exception 'Allocation lines total % cents but the amount to allocate is % cents', lines_total, s.total_minor
      using errcode = 'check_violation';
  end if;
  if s.source_transaction_id is not null then
    select abs(amount_minor) into source_total from public.source_transactions where id = s.source_transaction_id;
  else
    select amount_minor into source_total from public.subscriptions where id = s.subscription_id;
  end if;
  if source_total <> s.total_minor then
    raise exception 'An allocation must cover exactly the source amount (% cents)', source_total
      using errcode = 'check_violation';
  end if;
  return null;
end $$;

create constraint trigger allocation_lines_total after insert or update or delete on public.allocation_lines
  deferrable initially deferred for each row execute function private.check_allocation_total();
create constraint trigger allocation_sets_total after insert or update on public.allocation_sets
  deferrable initially deferred for each row execute function private.check_allocation_total();

create or replace function public.can_access_allocation_set(p_set uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.allocation_sets s
      left join public.source_transactions t on t.id = s.source_transaction_id
      left join public.subscriptions sub on sub.id = s.subscription_id
     where s.id = p_set
       and ((t.id is not null and public.can_access_financial_account(t.financial_account_id, 'accountant'))
            or (sub.id is not null and public.has_entity_role(sub.entity_id, 'accountant')))
  )
$$;

-- ---------------------------------------------------------------------------
-- Budgets
-- ---------------------------------------------------------------------------
create table public.budgets (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id),
  account_id uuid not null references public.accounts (id),
  product_id uuid references public.products (id),
  month date not null check (extract(day from month) = 1),
  amount_minor bigint not null check (amount_minor >= 0),
  unique (entity_id, account_id, product_id, month)
);

-- ---------------------------------------------------------------------------
-- Reporting views (security_invoker)
-- ---------------------------------------------------------------------------
-- Every posted expense line, with its source and product. Transfers and card
-- payments never appear here because they never touch expense accounts.
create view public.expense_register with (security_invoker = true) as
select l.entity_id, l.entry_id, l.entry_date, l.account_id, l.account_code, l.account_name, l.subtype,
       l.product_id, l.counterparty_entity_id,
       (l.debit_minor - l.credit_minor)::bigint as amount_minor, l.currency,
       l.entry_memo as memo, l.source_type,
       d.id as expense_detail_id, d.vendor, d.paid_by, d.owner_treatment, d.tax_label, d.receipt_document_id,
       d.source_transaction_id
  from public.ledger_lines l
  left join public.expense_details d on l.entry_id = any (d.journal_entry_ids)
 where l.account_type = 'expense';

create view public.monthly_spending with (security_invoker = true) as
select entity_id, date_trunc('month', entry_date)::date as month, account_id, product_id,
       sum(amount_minor)::bigint as amount_minor
  from public.expense_register
 group by 1, 2, 3, 4;

create view public.budget_vs_actual with (security_invoker = true) as
select b.entity_id, b.month, b.account_id, b.product_id, b.amount_minor as budget_minor,
       coalesce((select sum(m.amount_minor) from public.monthly_spending m
                  where m.entity_id = b.entity_id and m.month = b.month and m.account_id = b.account_id
                    -- A budget without a product covers the whole account.
                    and (b.product_id is null or m.product_id = b.product_id)), 0)::bigint as actual_minor
  from public.budgets b;

-- Management view of shared costs, per entity and product.
create view public.allocation_view with (security_invoker = true) as
select s.id as allocation_set_id, s.method, s.source_transaction_id, s.subscription_id,
       l.entity_id, l.product_id, l.amount_minor, coalesce(t.transaction_date, sub.next_renewal_date) as date
  from public.allocation_sets s
  join public.allocation_lines l on l.allocation_set_id = s.id
  left join public.source_transactions t on t.id = s.source_transaction_id
  left join public.subscriptions sub on sub.id = s.subscription_id;

-- ---------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------
create trigger audit_financial_accounts after insert or update or delete on public.financial_accounts
  for each row execute function private.write_audit('entity_id');
create trigger audit_source_transactions after insert or update or delete on public.source_transactions
  for each row execute function private.write_audit('entity_id');
create trigger audit_import_batches after insert or update or delete on public.import_batches
  for each row execute function private.write_audit();
create trigger audit_expense_details after insert or update or delete on public.expense_details
  for each row execute function private.write_audit('entity_id');
create trigger audit_subscriptions after insert or update or delete on public.subscriptions
  for each row execute function private.write_audit('entity_id');
create trigger audit_allocation_sets after insert or update or delete on public.allocation_sets
  for each row execute function private.write_audit();
create trigger audit_allocation_lines after insert or update or delete on public.allocation_lines
  for each row execute function private.write_audit('entity_id');
create trigger audit_budgets after insert or update or delete on public.budgets
  for each row execute function private.write_audit('entity_id');

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.financial_accounts enable row level security;
alter table public.import_batches enable row level security;
alter table public.source_transactions enable row level security;
alter table public.expense_details enable row level security;
alter table public.subscriptions enable row level security;
alter table public.allocation_sets enable row level security;
alter table public.allocation_lines enable row level security;
alter table public.budgets enable row level security;

revoke all on public.financial_accounts, public.import_batches, public.source_transactions, public.expense_details,
  public.subscriptions, public.allocation_sets, public.allocation_lines, public.budgets,
  public.transfer_candidates, public.expense_register, public.monthly_spending, public.budget_vs_actual,
  public.allocation_view from anon;

-- financial accounts: business ones by entity role; personal ones by their creator.
create policy fa_read on public.financial_accounts for select to authenticated
  using ((entity_id is not null and public.has_entity_role(entity_id, 'viewer'))
         or (entity_id is null and created_by = auth.uid() and private.is_mfa_session()));
create policy fa_insert on public.financial_accounts for insert to authenticated
  with check ((entity_id is not null and public.has_entity_role(entity_id, 'accountant'))
              or (entity_id is null and created_by = auth.uid() and public.is_portfolio_owner()));
create policy fa_update on public.financial_accounts for update to authenticated
  using ((entity_id is not null and public.has_entity_role(entity_id, 'accountant'))
         or (entity_id is null and created_by = auth.uid() and private.is_mfa_session()))
  with check ((entity_id is not null and public.has_entity_role(entity_id, 'accountant'))
              or (entity_id is null and created_by = auth.uid()));
revoke delete on public.financial_accounts from authenticated; -- deactivate instead

create policy batches_read on public.import_batches for select to authenticated
  using (public.can_access_financial_account(financial_account_id, 'viewer'));
revoke insert, update, delete on public.import_batches from authenticated; -- via import_transactions()

create policy txn_read on public.source_transactions for select to authenticated
  using (public.can_access_financial_account(financial_account_id, 'viewer'));
create policy txn_insert on public.source_transactions for insert to authenticated
  with check (public.can_access_financial_account(financial_account_id, 'accountant'));
create policy txn_update on public.source_transactions for update to authenticated
  using (public.can_access_financial_account(financial_account_id, 'accountant'))
  with check (public.can_access_financial_account(financial_account_id, 'accountant'));
revoke delete on public.source_transactions from authenticated; -- evidence is never deleted

create policy expense_details_read on public.expense_details for select to authenticated
  using (public.has_entity_role(entity_id, 'viewer'));
create policy expense_details_update on public.expense_details for update to authenticated
  using (public.has_entity_role(entity_id, 'accountant'))
  with check (public.has_entity_role(entity_id, 'accountant'));
revoke insert, delete on public.expense_details from authenticated; -- via post_expense()

-- Only descriptive fields of a posted expense may be edited directly.
create or replace function private.expense_details_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user = 'authenticated' and (
       new.source_transaction_id is distinct from old.source_transaction_id
       or new.entity_id is distinct from old.entity_id
       or new.expense_account_id is distinct from old.expense_account_id
       or new.product_id is distinct from old.product_id
       or new.paid_by is distinct from old.paid_by
       or new.owner_treatment is distinct from old.owner_treatment
       or new.journal_entry_ids is distinct from old.journal_entry_ids
       or new.status is distinct from old.status) then
    raise exception 'To change how an expense was posted, void it and post it again' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger expense_details_guard before update on public.expense_details
  for each row execute function private.expense_details_guard();

create policy subs_read on public.subscriptions for select to authenticated
  using (public.has_entity_role(entity_id, 'viewer'));
create policy subs_insert on public.subscriptions for insert to authenticated
  with check (public.has_entity_role(entity_id, 'accountant'));
create policy subs_update on public.subscriptions for update to authenticated
  using (public.has_entity_role(entity_id, 'accountant'))
  with check (public.has_entity_role(entity_id, 'accountant'));
revoke delete on public.subscriptions from authenticated; -- cancel instead

create policy alloc_sets_read on public.allocation_sets for select to authenticated
  using (public.can_access_allocation_set(id)
         or (created_by = auth.uid() and private.is_mfa_session()));
create policy alloc_sets_insert on public.allocation_sets for insert to authenticated
  with check (created_by = auth.uid() and (
    (source_transaction_id is not null
       and exists (select 1 from public.source_transactions t where t.id = source_transaction_id
                     and public.can_access_financial_account(t.financial_account_id, 'accountant')))
    or (subscription_id is not null
       and exists (select 1 from public.subscriptions s where s.id = subscription_id
                     and public.has_entity_role(s.entity_id, 'accountant')))));
create policy alloc_sets_update on public.allocation_sets for update to authenticated
  using (public.can_access_allocation_set(id)) with check (public.can_access_allocation_set(id));
create policy alloc_sets_delete on public.allocation_sets for delete to authenticated
  using (public.can_access_allocation_set(id));

create policy alloc_lines_read on public.allocation_lines for select to authenticated
  using (public.can_access_allocation_set(allocation_set_id) or public.has_entity_role(entity_id, 'viewer'));
create policy alloc_lines_write on public.allocation_lines for insert to authenticated
  with check (public.can_access_allocation_set(allocation_set_id) and public.has_entity_role(entity_id, 'viewer'));
create policy alloc_lines_update on public.allocation_lines for update to authenticated
  using (public.can_access_allocation_set(allocation_set_id))
  with check (public.can_access_allocation_set(allocation_set_id) and public.has_entity_role(entity_id, 'viewer'));
create policy alloc_lines_delete on public.allocation_lines for delete to authenticated
  using (public.can_access_allocation_set(allocation_set_id));

create policy budgets_read on public.budgets for select to authenticated
  using (public.has_entity_role(entity_id, 'viewer'));
create policy budgets_write on public.budgets for insert to authenticated
  with check (public.has_entity_role(entity_id, 'accountant'));
create policy budgets_update on public.budgets for update to authenticated
  using (public.has_entity_role(entity_id, 'accountant')) with check (public.has_entity_role(entity_id, 'accountant'));
create policy budgets_delete on public.budgets for delete to authenticated
  using (public.has_entity_role(entity_id, 'accountant'));

-- Function grants
revoke all on function public.can_access_financial_account(uuid, public.membership_role) from public, anon;
revoke all on function public.can_access_allocation_set(uuid) from public, anon;
revoke all on function public.import_transactions(uuid, jsonb, text, text) from public, anon;
revoke all on function public.post_expense(uuid, uuid, uuid, uuid, text, text, text, text, boolean) from public, anon;
revoke all on function public.void_expense(uuid, text) from public, anon;
revoke all on function public.record_manual_expense(uuid, date, bigint, text, uuid, uuid, uuid, text, text, text, text, boolean) from public, anon;
revoke all on function public.post_transfer(uuid, uuid) from public, anon;
revoke all on function public.post_owner_equity(uuid, text) from public, anon;
grant execute on function public.can_access_financial_account(uuid, public.membership_role) to authenticated;
grant execute on function public.can_access_allocation_set(uuid) to authenticated;
grant execute on function public.import_transactions(uuid, jsonb, text, text) to authenticated;
grant execute on function public.post_expense(uuid, uuid, uuid, uuid, text, text, text, text, boolean) to authenticated;
grant execute on function public.void_expense(uuid, text) to authenticated;
grant execute on function public.record_manual_expense(uuid, date, bigint, text, uuid, uuid, uuid, text, text, text, text, boolean) to authenticated;
grant execute on function public.post_transfer(uuid, uuid) to authenticated;
grant execute on function public.post_owner_equity(uuid, text) to authenticated;
grant execute on all functions in schema private to authenticated, service_role;
