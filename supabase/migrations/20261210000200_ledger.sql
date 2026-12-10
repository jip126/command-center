-- M2: double-entry ledger per legal entity.
--
-- Money is stored as bigint minor units (cents) with a currency code.
-- Posted entries are immutable; corrections are reversing entries.

create type public.account_type as enum ('asset', 'liability', 'equity', 'income', 'expense');
create type public.journal_status as enum ('draft', 'posted');
create type public.period_status as enum ('open', 'closed');

-- Subtypes drive reports and the CPA export. They are labels, not tax decisions.
create table public.account_subtypes (
  code text primary key,
  account_type public.account_type not null,
  name text not null,
  is_transfer_account boolean not null default false
);

insert into public.account_subtypes (code, account_type, name, is_transfer_account) values
  ('cash', 'asset', 'Cash', true),
  ('bank', 'asset', 'Bank account', true),
  ('payment_processor', 'asset', 'Payment processor balance', true),
  ('receivable', 'asset', 'Accounts receivable', false),
  ('intercompany_receivable', 'asset', 'Due from related entity', false),
  ('fixed_asset', 'asset', 'Equipment and other fixed assets', false),
  ('other_asset', 'asset', 'Other asset', false),
  ('credit_card', 'liability', 'Credit card', true),
  ('payable', 'liability', 'Accounts payable', false),
  ('intercompany_payable', 'liability', 'Due to related entity', false),
  ('due_to_owner', 'liability', 'Due to owner', false),
  ('loan_payable', 'liability', 'Loan payable', false),
  ('sales_tax_payable', 'liability', 'Sales tax payable', false),
  ('other_liability', 'liability', 'Other liability', false),
  ('owner_contribution', 'equity', 'Owner contributions', false),
  ('owner_distribution', 'equity', 'Owner distributions', false),
  ('retained_earnings', 'equity', 'Retained earnings', false),
  ('other_equity', 'equity', 'Other equity', false),
  ('revenue', 'income', 'Revenue', false),
  ('refunds_and_chargebacks', 'income', 'Refunds and chargebacks', false),
  ('other_income', 'income', 'Other income', false),
  ('platform_fees', 'expense', 'Platform and processing fees', false),
  ('startup_cost', 'expense', 'Startup costs', false),
  ('organizational_cost', 'expense', 'Organizational costs', false),
  ('development_cost', 'expense', 'Software and product development', false),
  ('operating_expense', 'expense', 'Operating expense', false),
  ('tax_payment', 'expense', 'Taxes and licenses', false),
  ('other_expense', 'expense', 'Other expense', false);

-- Generic starter chart. Your CPA may adjust it; each entity gets its own copy.
create table public.chart_template_accounts (
  template_code text not null,
  code text not null,
  name text not null,
  subtype text not null references public.account_subtypes (code),
  primary key (template_code, code)
);

insert into public.chart_template_accounts (template_code, code, name, subtype) values
  ('small_business', '1000', 'Business checking', 'bank'),
  ('small_business', '1050', 'Cash on hand', 'cash'),
  ('small_business', '1100', 'Payment processor balances', 'payment_processor'),
  ('small_business', '1200', 'Accounts receivable', 'receivable'),
  ('small_business', '1300', 'Due from related entities', 'intercompany_receivable'),
  ('small_business', '1500', 'Equipment', 'fixed_asset'),
  ('small_business', '2000', 'Business credit card', 'credit_card'),
  ('small_business', '2100', 'Accounts payable', 'payable'),
  ('small_business', '2200', 'Due to related entities', 'intercompany_payable'),
  ('small_business', '2300', 'Due to owner', 'due_to_owner'),
  ('small_business', '2400', 'Loans payable', 'loan_payable'),
  ('small_business', '3000', 'Owner contributions', 'owner_contribution'),
  ('small_business', '3100', 'Owner distributions', 'owner_distribution'),
  ('small_business', '3900', 'Retained earnings', 'retained_earnings'),
  ('small_business', '4000', 'Revenue', 'revenue'),
  ('small_business', '4900', 'Refunds and chargebacks', 'refunds_and_chargebacks'),
  ('small_business', '5000', 'Platform and processing fees', 'platform_fees'),
  ('small_business', '6000', 'Startup costs', 'startup_cost'),
  ('small_business', '6100', 'Organizational costs', 'organizational_cost'),
  ('small_business', '6200', 'Software and development', 'development_cost'),
  ('small_business', '6300', 'Software subscriptions', 'operating_expense'),
  ('small_business', '6400', 'Hosting and infrastructure', 'operating_expense'),
  ('small_business', '6500', 'Developer and store accounts', 'operating_expense'),
  ('small_business', '6600', 'Legal and professional fees', 'operating_expense'),
  ('small_business', '6700', 'Filing fees, taxes and licenses', 'tax_payment'),
  ('small_business', '6800', 'Advertising', 'operating_expense'),
  ('small_business', '6900', 'Other expenses', 'other_expense');

create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id) on delete restrict,
  code text not null,
  name text not null,
  account_type public.account_type not null,
  subtype text not null references public.account_subtypes (code),
  parent_account_id uuid references public.accounts (id),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (entity_id, code),
  unique (entity_id, id)
);

-- Subtype must belong to the account's type.
create or replace function private.check_account_subtype()
returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.account_subtypes s
                 where s.code = new.subtype and s.account_type = new.account_type) then
    raise exception 'Subtype % does not belong to account type %', new.subtype, new.account_type
      using errcode = 'check_violation';
  end if;
  if new.parent_account_id is not null and not exists (
       select 1 from public.accounts p where p.id = new.parent_account_id and p.entity_id = new.entity_id) then
    raise exception 'A parent account must belong to the same entity' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger accounts_subtype_check before insert or update on public.accounts
  for each row execute function private.check_account_subtype();

-- Monthly accounting periods per entity.
create table public.accounting_periods (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id) on delete restrict,
  period_start date not null check (extract(day from period_start) = 1),
  period_end date not null,
  status public.period_status not null default 'open',
  closed_at timestamptz,
  closed_by uuid,
  unique (entity_id, period_start),
  check (period_end = (period_start + interval '1 month' - interval '1 day')::date)
);

create table public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id) on delete restrict,
  entry_date date not null,
  memo text,
  status public.journal_status not null default 'draft',
  source_type text check (source_type in (
    'manual', 'expense', 'transfer', 'intercompany', 'owner_equity', 'reversal', 'opening_balance',
    'adjustment', 'revenue', 'import'
  )),
  source_id uuid,
  reverses_entry_id uuid unique references public.journal_entries (id),
  intercompany_group_id uuid,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  posted_by uuid,
  posted_at timestamptz,
  unique (entity_id, id)
);
create index journal_entries_entity_date_idx on public.journal_entries (entity_id, entry_date);

create table public.journal_lines (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null,
  entity_id uuid not null,
  line_no smallint not null check (line_no > 0),
  account_id uuid not null,
  debit_minor bigint not null default 0 check (debit_minor >= 0),
  credit_minor bigint not null default 0 check (credit_minor >= 0),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  product_id uuid references public.products (id),
  counterparty_entity_id uuid references public.legal_entities (id),
  memo text,
  unique (entry_id, line_no),
  -- Exactly one side carries an amount.
  check ((debit_minor > 0 and credit_minor = 0) or (credit_minor > 0 and debit_minor = 0)),
  -- Line, entry and account must all belong to the same entity.
  foreign key (entity_id, entry_id) references public.journal_entries (entity_id, id) on delete cascade,
  foreign key (entity_id, account_id) references public.accounts (entity_id, id)
);
create index journal_lines_account_idx on public.journal_lines (account_id);

-- Product tags must belong to the same entity as the line.
create or replace function private.check_line_product()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.product_id is not null and not exists (
       select 1 from public.products p where p.id = new.product_id and p.entity_id = new.entity_id) then
    raise exception 'Product belongs to a different entity' using errcode = 'check_violation';
  end if;
  if new.counterparty_entity_id = new.entity_id then
    raise exception 'An intercompany counterparty must be a different entity' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger journal_lines_product_check before insert or update on public.journal_lines
  for each row execute function private.check_line_product();

-- ---------------------------------------------------------------------------
-- Immutability and posting rules
-- ---------------------------------------------------------------------------
create or replace function private.ensure_period(p_entity uuid, p_date date)
returns public.accounting_periods
language plpgsql security definer set search_path = '' as $$
declare
  p public.accounting_periods;
  start_d date := date_trunc('month', p_date)::date;
begin
  insert into public.accounting_periods (entity_id, period_start, period_end)
  values (p_entity, start_d, (start_d + interval '1 month' - interval '1 day')::date)
  on conflict (entity_id, period_start) do nothing;
  select * into p from public.accounting_periods where entity_id = p_entity and period_start = start_d;
  return p;
end $$;

-- Security definer so the balance check always sees every line, regardless of RLS.
create or replace function private.guard_journal_entry()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  debits bigint;
  credits bigint;
  line_count int;
  currencies int;
  period public.accounting_periods;
begin
  if tg_op = 'DELETE' then
    if old.status = 'posted' then
      raise exception 'Posted journal entries cannot be deleted. Record a reversing entry instead.'
        using errcode = 'check_violation';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'Journal entries are created as drafts and posted with post_journal_entry()'
        using errcode = 'check_violation';
    end if;
    new.posted_at := null;
    new.posted_by := null;
    return new;
  end if;

  -- UPDATE
  if old.status = 'posted' then
    raise exception 'Posted journal entries cannot be changed. Record a reversing entry instead.'
      using errcode = 'check_violation';
  end if;

  if new.entity_id is distinct from old.entity_id then
    raise exception 'A journal entry cannot move to another entity' using errcode = 'check_violation';
  end if;

  if new.status = 'posted' then
    select coalesce(sum(debit_minor), 0), coalesce(sum(credit_minor), 0), count(*), count(distinct currency)
      into debits, credits, line_count, currencies
      from public.journal_lines where entry_id = new.id;

    if line_count < 2 then
      raise exception 'A journal entry needs at least two lines' using errcode = 'check_violation';
    end if;
    if debits <> credits then
      raise exception 'Journal entry is not balanced: debits % and credits % (cents)', debits, credits
        using errcode = 'check_violation';
    end if;
    if currencies <> 1 then
      raise exception 'All lines of one entry must use the same currency' using errcode = 'check_violation';
    end if;

    period := private.ensure_period(new.entity_id, new.entry_date);
    if period.status = 'closed' then
      raise exception 'The accounting period starting % is closed', period.period_start
        using errcode = 'check_violation';
    end if;

    new.posted_at := now();
    new.posted_by := auth.uid();
  end if;
  return new;
end $$;

create trigger journal_entries_guard
  before insert or update or delete on public.journal_entries
  for each row execute function private.guard_journal_entry();

create or replace function private.guard_journal_line()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  st public.journal_status;
begin
  select status into st from public.journal_entries
   where id = case when tg_op = 'DELETE' then old.entry_id else new.entry_id end;
  -- A cascade from deleting a draft entry finds no parent row: allow it.
  if st = 'posted' then
    raise exception 'Lines of a posted journal entry cannot be changed' using errcode = 'check_violation';
  end if;
  if tg_op = 'UPDATE' and new.entry_id <> old.entry_id then
    raise exception 'A journal line cannot move to another entry' using errcode = 'check_violation';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

create trigger journal_lines_guard
  before insert or update or delete on public.journal_lines
  for each row execute function private.guard_journal_line();

-- Closed periods cannot be reopened silently: every change is audited, and
-- only owners may close or reopen.
create or replace function public.set_period_status(p_entity uuid, p_period_start date, p_status public.period_status)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.has_entity_role(p_entity, 'owner') then
    raise exception 'Only an owner of this entity can close or reopen periods' using errcode = 'insufficient_privilege';
  end if;
  perform private.ensure_period(p_entity, p_period_start);
  update public.accounting_periods
     set status = p_status,
         closed_at = case when p_status = 'closed' then now() end,
         closed_by = case when p_status = 'closed' then auth.uid() end
   where entity_id = p_entity and period_start = date_trunc('month', p_period_start)::date;
end $$;

-- ---------------------------------------------------------------------------
-- Posting and reversing
-- ---------------------------------------------------------------------------
create or replace function public.post_journal_entry(p_entry uuid)
returns void language plpgsql set search_path = '' as $$
begin
  update public.journal_entries set status = 'posted' where id = p_entry and status = 'draft';
  if not found then
    raise exception 'Draft journal entry % not found or not accessible', p_entry using errcode = 'no_data_found';
  end if;
end $$;

-- Creates and posts the mirror image of a posted entry.
create or replace function public.reverse_journal_entry(p_entry uuid, p_date date default null, p_memo text default null)
returns uuid language plpgsql set search_path = '' as $$
declare
  orig public.journal_entries;
  new_id uuid;
begin
  select * into orig from public.journal_entries where id = p_entry;
  if orig.id is null then
    raise exception 'Journal entry % not found or not accessible', p_entry using errcode = 'no_data_found';
  end if;
  if orig.status <> 'posted' then
    raise exception 'Only posted entries are reversed; edit or delete the draft instead' using errcode = 'check_violation';
  end if;

  insert into public.journal_entries (entity_id, entry_date, memo, source_type, source_id, reverses_entry_id,
                                      intercompany_group_id)
  values (orig.entity_id, coalesce(p_date, orig.entry_date),
          coalesce(p_memo, 'Reversal of: ' || coalesce(orig.memo, orig.id::text)),
          'reversal', orig.id, orig.id, orig.intercompany_group_id)
  returning id into new_id;

  insert into public.journal_lines (entry_id, entity_id, line_no, account_id, debit_minor, credit_minor, currency,
                                    product_id, counterparty_entity_id, memo)
  select new_id, l.entity_id, l.line_no, l.account_id, l.credit_minor, l.debit_minor, l.currency,
         l.product_id, l.counterparty_entity_id, l.memo
    from public.journal_lines l where l.entry_id = orig.id;

  perform public.post_journal_entry(new_id);
  return new_id;
end $$;

-- ---------------------------------------------------------------------------
-- Seed every new entity with the starter chart of accounts.
-- ---------------------------------------------------------------------------
create or replace function private.seed_chart_of_accounts()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.accounts (entity_id, code, name, account_type, subtype, currency)
  select new.id, t.code, t.name, s.account_type, t.subtype, new.base_currency
    from public.chart_template_accounts t
    join public.account_subtypes s on s.code = t.subtype
   where t.template_code = 'small_business';
  return new;
end $$;

create trigger legal_entities_seed_chart after insert on public.legal_entities
  for each row execute function private.seed_chart_of_accounts();

-- ---------------------------------------------------------------------------
-- Reporting views (security_invoker so they obey the caller's RLS)
-- ---------------------------------------------------------------------------
create view public.trial_balance with (security_invoker = true) as
select a.entity_id,
       a.id as account_id,
       a.code,
       a.name,
       a.account_type,
       a.subtype,
       l.currency,
       sum(l.debit_minor)::bigint as debit_minor,
       sum(l.credit_minor)::bigint as credit_minor,
       (sum(l.debit_minor) - sum(l.credit_minor))::bigint as net_debit_minor
  from public.accounts a
  join public.journal_lines l on l.account_id = a.id
  join public.journal_entries e on e.id = l.entry_id and e.status = 'posted'
 group by a.entity_id, a.id, a.code, a.name, a.account_type, a.subtype, l.currency;

-- Posted ledger lines with dates, for P&L, balance sheet and general ledger by date range.
create view public.ledger_lines with (security_invoker = true) as
select e.entity_id, e.id as entry_id, e.entry_date, e.memo as entry_memo, e.source_type,
       e.reverses_entry_id, l.id as line_id, l.line_no, l.account_id, a.code as account_code,
       a.name as account_name, a.account_type, a.subtype, l.debit_minor, l.credit_minor, l.currency,
       l.product_id, l.counterparty_entity_id, l.memo
  from public.journal_entries e
  join public.journal_lines l on l.entry_id = e.id
  join public.accounts a on a.id = l.account_id
 where e.status = 'posted';

-- ---------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------
create trigger audit_accounts after insert or update or delete on public.accounts
  for each row execute function private.write_audit('entity_id');
create trigger audit_periods after insert or update or delete on public.accounting_periods
  for each row execute function private.write_audit('entity_id');
create trigger audit_journal_entries after insert or update or delete on public.journal_entries
  for each row execute function private.write_audit('entity_id');
create trigger audit_journal_lines after insert or update or delete on public.journal_lines
  for each row execute function private.write_audit('entity_id');

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.account_subtypes enable row level security;
alter table public.chart_template_accounts enable row level security;
alter table public.accounts enable row level security;
alter table public.accounting_periods enable row level security;
alter table public.journal_entries enable row level security;
alter table public.journal_lines enable row level security;

revoke all on public.account_subtypes, public.chart_template_accounts, public.accounts,
  public.accounting_periods, public.journal_entries, public.journal_lines,
  public.trial_balance, public.ledger_lines from anon;

create policy subtypes_read on public.account_subtypes for select to authenticated using (private.is_mfa_session());
create policy templates_read on public.chart_template_accounts for select to authenticated using (private.is_mfa_session());
revoke insert, update, delete on public.account_subtypes, public.chart_template_accounts from authenticated;

create policy accounts_read on public.accounts for select to authenticated
  using (public.has_entity_role(entity_id, 'viewer'));
create policy accounts_insert on public.accounts for insert to authenticated
  with check (public.has_entity_role(entity_id, 'accountant'));
create policy accounts_update on public.accounts for update to authenticated
  using (public.has_entity_role(entity_id, 'accountant'))
  with check (public.has_entity_role(entity_id, 'accountant'));
revoke delete on public.accounts from authenticated; -- deactivate instead

create policy periods_read on public.accounting_periods for select to authenticated
  using (public.has_entity_role(entity_id, 'viewer'));
revoke insert, update, delete on public.accounting_periods from authenticated; -- via set_period_status()

create policy entries_read on public.journal_entries for select to authenticated
  using (public.has_entity_role(entity_id, 'viewer'));
create policy entries_insert on public.journal_entries for insert to authenticated
  with check (public.has_entity_role(entity_id, 'accountant'));
create policy entries_update on public.journal_entries for update to authenticated
  using (public.has_entity_role(entity_id, 'accountant'))
  with check (public.has_entity_role(entity_id, 'accountant'));
create policy entries_delete_draft on public.journal_entries for delete to authenticated
  using (public.has_entity_role(entity_id, 'accountant') and status = 'draft');

create policy lines_read on public.journal_lines for select to authenticated
  using (public.has_entity_role(entity_id, 'viewer'));
create policy lines_insert on public.journal_lines for insert to authenticated
  with check (public.has_entity_role(entity_id, 'accountant'));
create policy lines_update on public.journal_lines for update to authenticated
  using (public.has_entity_role(entity_id, 'accountant'))
  with check (public.has_entity_role(entity_id, 'accountant'));
create policy lines_delete on public.journal_lines for delete to authenticated
  using (public.has_entity_role(entity_id, 'accountant'));

revoke all on function public.set_period_status(uuid, date, public.period_status) from public, anon;
grant execute on function public.set_period_status(uuid, date, public.period_status) to authenticated;
revoke all on function public.post_journal_entry(uuid) from public, anon;
grant execute on function public.post_journal_entry(uuid) to authenticated;
revoke all on function public.reverse_journal_entry(uuid, date, text) from public, anon;
grant execute on function public.reverse_journal_entry(uuid, date, text) to authenticated;
grant execute on all functions in schema private to authenticated, service_role;
