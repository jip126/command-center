-- One shared business credit card (held by one business) pays for every
-- business. Its purchases land in an inbox under "Pattin Holdings", where each
-- one is routed either as shared (split evenly across the active businesses)
-- or to a single business. Routing posts real expenses through the existing
-- expense functions, so the paying business records what the others owe it.
-- Works for manually entered and CSV-imported card rows now, and Plaid rows later.

alter table public.source_transactions
  add column routed_to text check (routed_to in ('shared', 'business')),
  add column routed_at timestamptz;

-- Purchases (money out) on business credit cards, with a suggested category
-- taken from the last posted expense with the same vendor or description.
create view public.card_purchases with (security_invoker = true) as
select t.id, t.financial_account_id, t.entity_id as card_entity_id, t.source, t.transaction_date, t.amount_minor,
       t.description, t.payee, t.review_status, t.routed_to, t.routed_at, t.created_at,
       f.nickname as card_nickname, f.mask as card_mask,
       (select a.code
          from public.source_transactions s
          join public.expense_details d on d.source_transaction_id = s.id and d.status = 'posted'
          join public.accounts a on a.id = d.expense_account_id
         where s.id <> t.id
           and lower(coalesce(nullif(s.payee, ''), s.description)) = lower(coalesce(nullif(t.payee, ''), t.description))
         order by d.created_at desc
         limit 1) as suggested_code,
       -- An imported row that matches one already entered by hand on the same card
       -- (same amount, within 5 days) is probably the same purchase.
       (t.source <> 'manual' and exists (
          select 1 from public.source_transactions m
           where m.financial_account_id = t.financial_account_id and m.source = 'manual' and m.id <> t.id
             and m.amount_minor = t.amount_minor and m.removed_at is null and m.review_status <> 'ignored'
             and abs(m.transaction_date - t.transaction_date) <= 5)) as possible_duplicate
  from public.source_transactions t
  join public.financial_accounts f on f.id = t.financial_account_id
 where f.ownership = 'business' and f.account_type = 'credit_card'
   and t.removed_at is null and t.status = 'posted' and t.amount_minor < 0;

grant select on public.card_purchases to authenticated;

-- Cash Flow: a card purchase not yet assigned belongs to no business yet, so it is
-- left out of the card-holding business's totals until it is routed.
create or replace view public.cash_flow_items with (security_invoker = true) as
select fa.entity_id, t.transaction_date as item_date, 'in'::text as direction,
       case when t.kind is null and t.review_status = 'unreviewed' then 'unreviewed' else 'counted' end as status,
       t.amount_minor, coalesce(nullif(t.description, ''), 'Deposit') as label, t.payee as counterparty,
       t.id as source_transaction_id, fa.nickname as account_name
  from public.source_transactions t
  join public.financial_accounts fa on fa.id = t.financial_account_id
 where fa.ownership = 'business' and fa.entity_id is not null
   and t.amount_minor > 0 and t.status = 'posted' and t.removed_at is null and t.review_status <> 'ignored'
   and (t.kind is null or t.kind in ('income', 'other'))
union all
select r.entity_id, r.entry_date, 'out', 'counted', r.amount_minor, r.account_name, r.vendor,
       r.source_transaction_id, null
  from public.expense_register r
union all
select fa.entity_id, t.transaction_date, 'out',
       case when t.source <> 'manual' and exists (
              select 1 from public.source_transactions m
               where m.financial_account_id = t.financial_account_id and m.source = 'manual' and m.id <> t.id
                 and m.amount_minor = t.amount_minor and m.removed_at is null
                 and abs(m.transaction_date - t.transaction_date) <= 5)
            then 'possible_duplicate' else 'unreviewed' end,
       -t.amount_minor, coalesce(nullif(t.description, ''), 'Withdrawal'), t.payee, t.id, fa.nickname
  from public.source_transactions t
  join public.financial_accounts fa on fa.id = t.financial_account_id
 where fa.ownership = 'business' and fa.entity_id is not null and fa.account_type <> 'credit_card'
   and t.amount_minor < 0 and t.status = 'posted' and t.removed_at is null and t.review_status <> 'ignored'
   and t.kind is null
   and not exists (select 1 from public.expense_details d where d.source_transaction_id = t.id and d.status = 'posted');

-- Adds a card purchase by hand, waiting to be routed (for cards without a feed).
create or replace function public.add_card_purchase(p_account uuid, p_date date, p_amount_minor bigint, p_description text,
                                                    p_payee text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  fpr text;
  occ int;
  t uuid;
begin
  if not public.can_access_financial_account(p_account, 'accountant') then
    raise exception 'Financial account not found or not accessible' using errcode = 'insufficient_privilege';
  end if;
  if p_amount_minor is null or p_amount_minor <= 0 then
    raise exception 'Enter the amount spent as a positive number' using errcode = 'check_violation';
  end if;
  fpr := public.transaction_fingerprint(p_date, -p_amount_minor, coalesce(p_description, ''));
  select coalesce(max(occurrence), 0) + 1 into occ from public.source_transactions
   where financial_account_id = p_account and fingerprint = fpr;
  insert into public.source_transactions (financial_account_id, source, transaction_date, amount_minor, description,
                                          payee, fingerprint, occurrence)
  values (p_account, 'manual', p_date, -p_amount_minor, coalesce(p_description, ''), nullif(p_payee, ''), fpr, occ)
  returning id into t;
  return t;
end $$;

-- Routes one card purchase.
--   p_target  'shared', or a business id
--   p_code    the category code (every business has the same chart)
--   p_entities  for shared: which businesses share it (default: every business
--               that is not closing or closed). Split evenly; leftover cents go
--               to the first businesses alphabetically.
create or replace function public.route_card_purchase(p_transaction uuid, p_target text, p_code text,
                                                      p_vendor text default null, p_entities uuid[] default null)
returns uuid[] language plpgsql security invoker set search_path = '' as $$
declare
  t public.source_transactions;
  total bigint;
  n int;
  base bigint;
  rem bigint;
  i int := 0;
  e record;
  acct uuid;
  share bigint;
  lines jsonb := '[]';
  out uuid[];
begin
  select * into t from public.source_transactions where id = p_transaction;
  if t.id is null or not public.can_access_financial_account(t.financial_account_id, 'accountant') then
    raise exception 'Purchase not found or not accessible' using errcode = 'no_data_found';
  end if;
  if t.review_status <> 'unreviewed' then
    raise exception 'This purchase has already been routed' using errcode = 'unique_violation';
  end if;
  if t.amount_minor >= 0 then
    raise exception 'Only purchases can be routed' using errcode = 'check_violation';
  end if;
  total := -t.amount_minor;

  if p_target = 'shared' then
    select count(*) into n
      from public.legal_entities le
     where (case when p_entities is null then le.stage::text not in ('closing', 'closed') else le.id = any (p_entities) end)
       and public.has_entity_role(le.id, 'accountant');
    if n = 0 then
      raise exception 'Choose at least one business to share it' using errcode = 'check_violation';
    end if;
    base := total / n;
    rem := total % n;
    for e in
      select le.id, le.legal_name
        from public.legal_entities le
       where (case when p_entities is null then le.stage::text not in ('closing', 'closed') else le.id = any (p_entities) end)
         and public.has_entity_role(le.id, 'accountant')
       order by regexp_replace(lower(le.legal_name), '^(the|a|an)\s+', ''), le.id
    loop
      i := i + 1;
      share := base + case when i <= rem then 1 else 0 end;
      continue when share = 0;
      select id into acct from public.accounts
       where entity_id = e.id and code = p_code and account_type = 'expense' and is_active;
      if acct is null then
        raise exception '% has no category with code %', e.legal_name, p_code using errcode = 'check_violation';
      end if;
      lines := lines || jsonb_build_array(jsonb_build_object('entity', e.id, 'expense_account', acct, 'amount_minor', share::text));
    end loop;
    if jsonb_array_length(lines) = 1 then
      out := array[public.post_expense(t.id, (lines -> 0 ->> 'entity')::uuid, (lines -> 0 ->> 'expense_account')::uuid,
                                       null, nullif(p_vendor, ''))];
    else
      out := public.post_split_expense(t.id, lines, nullif(p_vendor, ''));
    end if;
    update public.source_transactions set routed_to = 'shared', routed_at = now() where id = t.id;
  else
    select id into acct from public.accounts
     where entity_id = p_target::uuid and code = p_code and account_type = 'expense' and is_active;
    if acct is null then
      raise exception 'That business has no category with code %', p_code using errcode = 'check_violation';
    end if;
    out := array[public.post_expense(t.id, p_target::uuid, acct, null, nullif(p_vendor, ''))];
    update public.source_transactions set routed_to = 'business', routed_at = now() where id = t.id;
  end if;
  return out;
end $$;

-- Marks expenses entered elsewhere (Quick Expense "Shared expense") as shared,
-- so they are listed under Pattin Holdings too.
create or replace function public.mark_shared_expense(p_details uuid[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.source_transactions s
     set routed_to = 'shared', routed_at = coalesce(s.routed_at, now())
   where s.id in (select d.source_transaction_id from public.expense_details d where d.id = any (p_details))
     and public.can_access_financial_account(s.financial_account_id, 'accountant');
end $$;

revoke all on function public.add_card_purchase(uuid, date, bigint, text, text) from public, anon;
revoke all on function public.route_card_purchase(uuid, text, text, text, uuid[]) from public, anon;
revoke all on function public.mark_shared_expense(uuid[]) from public, anon;
grant execute on function public.add_card_purchase(uuid, date, bigint, text, text) to authenticated;
grant execute on function public.route_card_purchase(uuid, text, text, text, uuid[]) to authenticated;
grant execute on function public.mark_shared_expense(uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- Readiness: one shared card covers every business.
-- ---------------------------------------------------------------------------
update public.readiness_templates
   set title = 'Set up the shared business credit card',
       description = 'One business card covers every business. Its purchases are routed under Pattin Holdings.'
 where code = 'business_credit_card';
update public.tasks
   set title = 'Set up the shared business credit card',
       description = 'One business card covers every business. Its purchases are routed under Pattin Holdings.'
 where template_code = 'business_credit_card';

create or replace function private.complete_shared_card_readiness()
returns void language sql security definer set search_path = '' as $$
  select private.complete_readiness(le.id, 'business_credit_card')
    from public.legal_entities le
   where exists (select 1 from public.financial_accounts f
                  where f.ownership = 'business' and f.account_type = 'credit_card' and f.is_active)
$$;

create or replace function private.readiness_from_account()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.entity_id is not null and new.is_active then
    if new.account_type in ('checking', 'savings') then
      perform private.complete_readiness(new.entity_id, 'business_bank_account');
    elsif new.account_type = 'credit_card' then
      perform private.complete_shared_card_readiness();
    elsif new.account_type = 'payment_processor' then
      perform private.complete_readiness(new.entity_id, 'payment_processor');
    end if;
  end if;
  return new;
end $$;

create or replace function private.seed_readiness_trigger()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.seed_readiness(new.id);
  if exists (select 1 from public.financial_accounts f
              where f.ownership = 'business' and f.account_type = 'credit_card' and f.is_active) then
    perform private.complete_readiness(new.id, 'business_credit_card');
  end if;
  return new;
end $$;

select private.complete_shared_card_readiness();

-- Spelling fix (Patrick 2026-12-11): the card-holding business is "Consigliere".
update public.legal_entities
   set legal_name = replace(legal_name, 'Consiglieri', 'Consigliere')
 where legal_name like '%Consiglieri%';
