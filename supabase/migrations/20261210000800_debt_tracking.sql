-- Financial accounts per business, debt tracking and "no outstanding debt".
-- Patrick runs each business with as little debt as possible: a business either
-- confirms it has no debt, or records each loan and line of credit in enough
-- detail to track it to payoff.

-- Lines of credit are their own account type (posted to a loan payable account).
alter table public.financial_accounts drop constraint financial_accounts_account_type_check;
alter table public.financial_accounts add constraint financial_accounts_account_type_check check (account_type in (
  'checking', 'savings', 'credit_card', 'line_of_credit', 'loan', 'cash', 'payment_processor', 'other'
));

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
           when 'line_of_credit' then 'loan_payable'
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


-- Debt details. Rates are basis points (24.99% APR = 2499) so no floats are stored.
alter table public.financial_accounts
  add column credit_limit_minor bigint check (credit_limit_minor is null or credit_limit_minor >= 0),
  add column original_amount_minor bigint check (original_amount_minor is null or original_amount_minor >= 0),
  add column interest_rate_bps int check (interest_rate_bps is null or interest_rate_bps between 0 and 10000),
  add column minimum_payment_minor bigint check (minimum_payment_minor is null or minimum_payment_minor >= 0),
  add column payment_due_day smallint check (payment_due_day is null or payment_due_day between 1 and 31),
  add column maturity_date date,
  add column lender_contact text,
  add column closed_on date;

-- Per-business debt position: unknown until the owner says, then none or has_debt.
alter table public.legal_entities
  add column debt_status text not null default 'unknown' check (debt_status in ('unknown', 'none', 'has_debt')),
  add column debt_status_confirmed_at timestamptz;

create or replace function private.debt_status_touch()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.debt_status is distinct from old.debt_status then
    new.debt_status_confirmed_at := case when new.debt_status = 'unknown' then null else now() end;
  end if;
  return new;
end $$;
create trigger legal_entities_debt_status before update on public.legal_entities
  for each row execute function private.debt_status_touch();

-- Adding a loan or line of credit means the business has debt.
create or replace function private.debt_from_account()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.entity_id is not null and new.is_active and new.account_type in ('loan', 'line_of_credit') then
    update public.legal_entities set debt_status = 'has_debt' where id = new.entity_id and debt_status <> 'has_debt';
  end if;
  return new;
end $$;
create trigger financial_accounts_debt after insert on public.financial_accounts
  for each row execute function private.debt_from_account();

-- What's missing for each account, so the app can call it out.
create view public.financial_account_gaps with (security_invoker = true) as
select f.id, f.entity_id, array_remove(array[
         case when f.institution is null or trim(f.institution) = '' then 'institution' end,
         case when f.mask is null and f.account_type <> 'cash' then 'last_digits' end,
         case when f.current_balance_minor is null then 'balance' end,
         case when f.account_type in ('credit_card', 'line_of_credit') and f.credit_limit_minor is null then 'credit_limit' end,
         case when f.account_type = 'loan' and f.original_amount_minor is null then 'original_amount' end,
         case when f.account_type in ('credit_card', 'line_of_credit', 'loan') and f.interest_rate_bps is null then 'interest_rate' end,
         case when f.account_type in ('credit_card', 'line_of_credit', 'loan') and f.payment_due_day is null then 'payment_due_day' end,
         case when f.account_type in ('line_of_credit', 'loan') and f.minimum_payment_minor is null then 'minimum_payment' end
       ], null) as missing
  from public.financial_accounts f
 where f.is_active;
grant select on public.financial_account_gaps to authenticated;

-- Readiness: every business must either confirm no debt or record its debt.
insert into public.readiness_templates (code, title, category, description, sort_order, only_when_formed) values
  ('debt_status', 'Confirm no debt, or record each loan and line of credit', 'banking',
   'Check "No outstanding debt" under Financial Accounts, or add each loan and line of credit with its details.', 55, false)
on conflict (code) do nothing;
select private.seed_readiness(id) from public.legal_entities;

-- The debt item is done when the business says it has no debt, or when every
-- debt account it has is fully described.
create or replace function private.sync_debt_readiness(p_entity uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  st text;
  debts int;
  incomplete int;
begin
  select debt_status into st from public.legal_entities where id = p_entity;
  select count(*), count(*) filter (where cardinality(g.missing) > 0) into debts, incomplete
    from public.financial_accounts f join public.financial_account_gaps g on g.id = f.id
   where f.entity_id = p_entity and f.is_active and f.account_type in ('loan', 'line_of_credit');
  if st = 'none' or (st = 'has_debt' and debts > 0 and incomplete = 0) then
    perform private.complete_readiness(p_entity, 'debt_status');
  else
    update public.tasks set status = 'not_started', completed_automatically = false
     where entity_id = p_entity and template_code = 'debt_status' and status = 'done' and completed_automatically;
  end if;
end $$;

create or replace function private.sync_debt_readiness_from_entity()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.sync_debt_readiness(new.id);
  return new;
end $$;
create trigger legal_entities_debt_readiness after update of debt_status on public.legal_entities
  for each row execute function private.sync_debt_readiness_from_entity();

create or replace function private.sync_debt_readiness_from_account()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.entity_id is not null then
    perform private.sync_debt_readiness(new.entity_id);
  end if;
  return new;
end $$;
create trigger financial_accounts_debt_readiness after insert or update on public.financial_accounts
  for each row execute function private.sync_debt_readiness_from_account();

-- You can't say "no debt" while an open loan or line of credit is recorded.
create or replace function private.check_no_debt()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.debt_status = 'none' and exists (
       select 1 from public.financial_accounts f
        where f.entity_id = new.id and f.is_active and f.account_type in ('loan', 'line_of_credit')
          and coalesce(f.current_balance_minor, 1) <> 0) then
    raise exception 'This business still has a loan or line of credit with a balance. Pay it off or close it first.'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger legal_entities_check_no_debt before update of debt_status on public.legal_entities
  for each row execute function private.check_no_debt();

grant execute on all functions in schema private to authenticated, service_role;
