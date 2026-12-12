-- Costs from before any business existed go to the first business formed (Patrick
-- 2026-12-12, as startup costs). Applies to any expense, CODB bills included (which
-- count by the end of the month they cover): when no business had been formed by
-- that date, the earliest-formed business may take it, and shared costs go to it.

-- The first business formed (earliest formation date).
create function private.first_business()
returns uuid
language sql stable security definer
set search_path = ''
as $$
  select e.id from public.legal_entities e
   where e.formation_date is not null
   order by e.formation_date, e.legal_name, e.id limit 1
$$;

-- "Existed" for the expense rule: formed by the date, or the first business formed
-- when no business had been formed by then. Every check uses this (the posting
-- trigger, CODB splits, the review list, realigning).
create or replace function private.existed_on(p_entity uuid, p_date date)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.legal_entities e
                  where e.id = p_entity and e.formation_date is not null and e.formation_date <= p_date)
      or (p_entity = private.first_business()
          and not exists (select 1 from public.legal_entities e where e.formation_date <= p_date))
$$;

-- Who shares a cost on a date: businesses formed by then and not winding down; if
-- none had been formed, the first business formed.
create or replace function private.sharers_on(p_date date)
returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  select e.id from public.legal_entities e
   where e.formation_date is not null and e.formation_date <= p_date
     and e.stage::text not in ('closing', 'closed')
  union all
  select private.first_business()
   where private.first_business() is not null
     and not exists (select 1 from public.legal_entities e where e.formation_date <= p_date)
$$;

create or replace function private.realign_transaction(p_txn uuid)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  t public.source_transactions;
  on_date date;
  pay public.shared_bill_payments;
  first_detail public.expense_details;
  is_shared boolean;
  targets jsonb;
  bad record;
  sh record;
  acct uuid;
  merged jsonb := '{}'::jsonb;
  key text;
  lines jsonb := '[]'::jsonb;
  notes text;
  want text[];
  have text[];
begin
  select * into t from public.source_transactions where id = p_txn;
  on_date := private.rule_date(t.id);
  select * into first_detail from public.expense_details
   where source_transaction_id = t.id and status = 'posted' order by line_no limit 1;
  if first_detail.id is null then
    return 'ok';
  end if;
  select string_agg(distinct d.notes, '; ') into notes
    from public.expense_details d where d.source_transaction_id = t.id and d.status = 'posted' and nullif(d.notes, '') is not null;

  select * into pay from public.shared_bill_payments
   where source_transaction_id = t.id and voided_at is null order by created_at desc limit 1;
  if pay.id is not null then
    begin
      lines := private.bill_lines(pay.bill_id, pay.amount_minor, on_date);
    exception when check_violation then
      return 'no_business_yet';
    end;
    -- Re-split only when formation dates call for it: a business on it wasn't formed
    -- by the month's end, or a business of the bill that was formed by then is
    -- missing. Other differences (a changed weight) leave the payment as it was.
    select array_agg(x ->> 'entity') into want from jsonb_array_elements(lines) x;
    select array_agg(distinct d.entity_id::text) into have
      from public.expense_details d where d.source_transaction_id = t.id and d.status = 'posted';
    if not exists (select 1 from unnest(have) h where not private.existed_on(h::uuid, on_date))
       and not exists (select 1 from unnest(want) w
                        where not (w = any (have))) then
      return 'ok';
    end if;
    perform set_config('cc.rule_date', on_date::text, true);
    perform public.reshare_expense(first_detail.id, lines, first_detail.vendor, first_detail.owner_treatment, notes);
    perform set_config('cc.rule_date', '', true);
    return 'fixed';
  end if;

  if not exists (select 1 from public.expense_details d where d.source_transaction_id = t.id and d.status = 'posted'
                   and not private.existed_on(d.entity_id, on_date)) then
    return 'ok';
  end if;
  if exists (select 1 from public.expense_details d where d.source_transaction_id = t.id and d.status = 'posted'
               and (exists (select 1 from public.trip_days where expense_detail_id = d.id)
                    or exists (select 1 from public.trip_items where expense_detail_id = d.id))) then
    return 'trip';
  end if;

  is_shared := (select count(distinct entity_id) from public.expense_details where source_transaction_id = t.id and status = 'posted') > 1
            or coalesce(t.routed_to = 'shared', false);

  select jsonb_agg(jsonb_build_object('entity', x.entity_id, 'weight', x.amt)) into targets
    from (select d.entity_id, sum(coalesce(d.amount_minor, abs(t.amount_minor))) as amt
            from public.expense_details d
           where d.source_transaction_id = t.id and d.status = 'posted' and private.existed_on(d.entity_id, on_date)
           group by d.entity_id) x;
  if targets is null then
    -- A cost from before any business existed goes to the first business formed
    -- (sharers_on gives it); otherwise a one-business cost waits for a person.
    if not is_shared and exists (select 1 from public.legal_entities e where e.formation_date <= on_date) then
      return 'one_business';
    end if;
    select jsonb_agg(jsonb_build_object('entity', s, 'weight', 1)) into targets from private.sharers_on(on_date) s;
    if targets is null then
      return 'no_business_yet';
    end if;
  end if;

  for bad in
    select d.entity_id, d.expense_account_id, coalesce(d.amount_minor, abs(t.amount_minor)) as amt
      from public.expense_details d
     where d.source_transaction_id = t.id and d.status = 'posted' and private.existed_on(d.entity_id, on_date)
  loop
    key := bad.entity_id || '|' || bad.expense_account_id;
    merged := merged || jsonb_build_object(key, coalesce((merged ->> key)::bigint, 0) + bad.amt);
  end loop;

  for bad in
    select d.entity_id, a.code, coalesce(d.amount_minor, abs(t.amount_minor)) as amt
      from public.expense_details d join public.accounts a on a.id = d.expense_account_id
     where d.source_transaction_id = t.id and d.status = 'posted' and not private.existed_on(d.entity_id, on_date)
  loop
    for sh in
      with m as (
        select (x ->> 'entity')::uuid as entity_id,
               bad.amt::numeric * (x ->> 'weight')::numeric / sum((x ->> 'weight')::numeric) over () as exact
          from jsonb_array_elements(targets) x
      ), f as (
        select entity_id, floor(exact)::bigint as base, exact - floor(exact) as frac from m
      ), r as (
        select f.*, row_number() over (order by frac desc, entity_id) as rn, bad.amt - sum(base) over () as leftover from f
      )
      select r.entity_id, r.base + case when r.rn <= r.leftover then 1 else 0 end as share from r
    loop
      continue when sh.share = 0;
      select id into acct from public.accounts
       where entity_id = sh.entity_id and code = bad.code and account_type = 'expense' and is_active
       order by code limit 1;
      if acct is null then
        return 'no_category';
      end if;
      key := sh.entity_id || '|' || acct;
      merged := merged || jsonb_build_object(key, coalesce((merged ->> key)::bigint, 0) + sh.share);
    end loop;
  end loop;

  select jsonb_agg(jsonb_build_object('entity', split_part(k, '|', 1), 'expense_account', split_part(k, '|', 2),
                                      'amount_minor', v) order by k)
    into lines
    from jsonb_each_text(merged) as m(k, v);

  perform public.reshare_expense(first_detail.id, lines, first_detail.vendor, first_detail.owner_treatment, notes);
  return 'fixed';
end
$$;
revoke all on function private.realign_transaction(uuid) from public, anon, authenticated;

-- Move early costs to the first business formed.
do $$
declare
  owner_id uuid;
begin
  select user_id into owner_id from public.portfolio_owners order by user_id limit 1;
  if owner_id is null then
    return;
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.realign_expenses();
  perform set_config('request.jwt.claims', '', true);
end
$$;
