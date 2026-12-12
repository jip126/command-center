-- CODB bills count by the month they cover, not the date paid (Patrick 2026-12-12).
-- A business shares a month's bill if it was formed by the end of that month
-- ("Unsub wasn't formed in July, so July bills don't credit Unsub"). Every other
-- expense still uses its own date.

-- The date the formation rule checks for a transaction: for a CODB payment, the
-- last day of the month it covers; otherwise the transaction date. While a bill is
-- being posted, pay_shared_bill passes its month in cc.rule_date (the payment row
-- is written after the expense lines).
create function private.rule_date(p_txn uuid)
returns date
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    nullif(current_setting('cc.rule_date', true), '')::date,
    (select (p.period_month + interval '1 month' - interval '1 day')::date
       from public.shared_bill_payments p
      where p.source_transaction_id = p_txn and p.voided_at is null
      order by p.created_at desc limit 1),
    (select t.transaction_date from public.source_transactions t where t.id = p_txn))
$$;

create or replace function private.expense_needs_formed_business()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  e public.legal_entities;
  d date;
  codb boolean;
begin
  if new.status <> 'posted' then
    return new;
  end if;
  d := private.rule_date(new.source_transaction_id);
  if private.existed_on(new.entity_id, d) then
    return new;
  end if;
  select * into e from public.legal_entities where id = new.entity_id;
  codb := nullif(current_setting('cc.rule_date', true), '') is not null
          or exists (select 1 from public.shared_bill_payments p where p.source_transaction_id = new.source_transaction_id and p.voided_at is null);
  if e.formation_date is null then
    raise exception '% has no formation date yet, so it can''t take expenses. Add its formation date on its Company tab, or choose another business.',
      e.legal_name using errcode = 'check_violation';
  end if;
  if codb then
    raise exception '% was formed on %, so it can''t share a bill for %.',
      e.legal_name, to_char(e.formation_date, 'FMMon FMDD, YYYY'), to_char(d, 'FMMonth YYYY') using errcode = 'check_violation';
  end if;
  raise exception '% was formed on %, so it can''t take an expense dated %.',
    e.legal_name, to_char(e.formation_date, 'FMMon FMDD, YYYY'), to_char(d, 'FMMon FMDD, YYYY') using errcode = 'check_violation';
end
$$;

-- How a bill splits on a date: the bill's businesses formed by then, by weight; if
-- none were, every business formed by then, evenly.
create function private.bill_lines(p_bill uuid, p_amount bigint, p_on date)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  b public.shared_bills;
  sharers jsonb;
  missing text;
  lines jsonb;
begin
  select * into b from public.shared_bills where id = p_bill;
  select jsonb_agg(jsonb_build_object('entity', m.entity_id, 'weight', m.weight)) into sharers
    from public.shared_bill_members m
   where m.bill_id = b.id and private.existed_on(m.entity_id, p_on);
  if sharers is null then
    select jsonb_agg(jsonb_build_object('entity', s, 'weight', 1)) into sharers from private.sharers_on(p_on) s;
  end if;
  if sharers is null then
    raise exception 'No business had been formed yet by %, so this bill can''t be assigned to one.',
      to_char(p_on, 'FMMonth YYYY') using errcode = 'check_violation';
  end if;
  select string_agg(e.legal_name, ', ') into missing
    from jsonb_array_elements(sharers) s join public.legal_entities e on e.id = (s ->> 'entity')::uuid
   where not exists (select 1 from public.accounts a where a.entity_id = e.id and a.code = b.category_code
                       and a.account_type = 'expense' and a.is_active);
  if missing is not null then
    raise exception '% has no category with code %', missing, b.category_code using errcode = 'check_violation';
  end if;
  with m as (
    select (s ->> 'entity')::uuid as entity_id,
           p_amount::numeric * (s ->> 'weight')::numeric / sum((s ->> 'weight')::numeric) over () as exact
      from jsonb_array_elements(sharers) s
  ), f as (
    select entity_id, floor(exact)::bigint as base, exact - floor(exact) as frac from m
  ), r as (
    select f.*, row_number() over (order by frac desc, entity_id) as rn, p_amount - sum(base) over () as leftover from f
  )
  select jsonb_agg(jsonb_build_object(
           'entity', r.entity_id,
           'expense_account', (select a.id from public.accounts a where a.entity_id = r.entity_id and a.code = b.category_code
                                 and a.account_type = 'expense' and a.is_active order by a.code limit 1),
           'amount_minor', (r.base + case when r.rn <= r.leftover then 1 else 0 end)::text) order by r.rn)
    into lines
    from r
   where r.base + case when r.rn <= r.leftover then 1 else 0 end > 0;
  return lines;
end
$$;
revoke all on function private.bill_lines(uuid, bigint, date) from public, anon;
grant execute on function private.bill_lines(uuid, bigint, date) to authenticated;

create or replace function public.pay_shared_bill(
  p_bill uuid, p_date date, p_amount_minor bigint, p_account uuid default null, p_owner_treatment text default null,
  p_period date default null
)
returns uuid language plpgsql set search_path = '' as $$
declare
  b public.shared_bills;
  acct uuid;
  lines jsonb;
  n int;
  details uuid[];
  txn uuid;
  payment uuid;
  memo text;
  covers date;
begin
  select * into b from public.shared_bills where id = p_bill;
  if b.id is null or not public.can_manage_shared_bill(p_bill) then
    raise exception 'Shared bill not found or not accessible' using errcode = 'no_data_found';
  end if;
  if p_amount_minor is null or p_amount_minor <= 0 then
    raise exception 'Enter the amount paid' using errcode = 'check_violation';
  end if;
  acct := coalesce(p_account, b.paying_financial_account_id);
  if acct is null then
    raise exception 'Choose the account it was paid from' using errcode = 'check_violation';
  end if;

  -- The last day of the month the bill covers.
  covers := (date_trunc('month', coalesce(p_period, p_date)) + interval '1 month' - interval '1 day')::date;
  lines := private.bill_lines(b.id, p_amount_minor, covers);
  n := coalesce(jsonb_array_length(lines), 0);
  if n = 0 then
    raise exception 'Choose at least one business to share this bill' using errcode = 'check_violation';
  end if;

  memo := b.name || ' (' || trim(to_char(coalesce(p_period, p_date), 'FMMonth YYYY')) || ')';
  perform set_config('cc.rule_date', covers::text, true);
  if n = 1 then
    details := array[public.record_manual_expense(acct, p_date, p_amount_minor, memo, (lines -> 0 ->> 'entity')::uuid,
                 (lines -> 0 ->> 'expense_account')::uuid, null, b.vendor, p_owner_treatment, null, null, true)];
  else
    details := public.record_split_expense(acct, p_date, memo, lines, b.vendor, p_owner_treatment);
  end if;
  perform set_config('cc.rule_date', '', true);
  select source_transaction_id into txn from public.expense_details where id = details[1];

  insert into public.shared_bill_payments (bill_id, paid_on, amount_minor, source_transaction_id, period_month)
  values (b.id, p_date, p_amount_minor, txn, date_trunc('month', coalesce(p_period, p_date))::date)
  returning id into payment;

  update public.shared_bills
     set next_due_date = case when next_due_date is null then next_due_date
                              else coalesce(private.next_due(greatest(next_due_date, p_date - 10), billing_frequency), next_due_date) end,
         paying_financial_account_id = coalesce(paying_financial_account_id, acct)
   where id = b.id;
  return payment;
end $$;
revoke all on function public.pay_shared_bill(uuid, date, bigint, uuid, text, date) from public, anon;
grant execute on function public.pay_shared_bill(uuid, date, bigint, uuid, text, date) to authenticated;

-- The review list checks CODB bills by their month too.
create or replace view public.expenses_before_formation with (security_invoker = true) as
select d.id as expense_detail_id, d.source_transaction_id, d.entity_id, e.legal_name, e.formation_date,
       t.transaction_date, coalesce(d.amount_minor, abs(t.amount_minor)) as amount_minor,
       coalesce(nullif(d.vendor, ''), nullif(t.payee, ''), t.description) as label,
       (exists (select 1 from public.trip_days td where td.expense_detail_id = d.id)
        or exists (select 1 from public.trip_items ti where ti.expense_detail_id = d.id)) as on_trip
  from public.expense_details d
  join public.source_transactions t on t.id = d.source_transaction_id
  join public.legal_entities e on e.id = d.entity_id
 where d.status = 'posted'
   and not private.existed_on(d.entity_id, private.rule_date(t.id));

-- Realigning: a CODB payment is split again the way the bill splits for its month
-- (adding a business of the bill formed during that month, as well as removing one
-- not formed yet). Other transactions move shares off businesses not formed by
-- their date, as before.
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
    if not is_shared then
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

-- Candidates now include every CODB payment, so bills gain a business formed during their month.
create or replace function public.realign_expenses()
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  txn uuid;
  outcome text;
  fixed int := 0;
  left_over int := 0;
begin
  for txn in
    select distinct v.source_transaction_id from public.expenses_before_formation v
     where public.has_entity_role(v.entity_id, 'accountant')
    union
    select p.source_transaction_id from public.shared_bill_payments p
     where p.voided_at is null and public.can_manage_shared_bill(p.bill_id)
       and exists (select 1 from public.expense_details d where d.source_transaction_id = p.source_transaction_id and d.status = 'posted')
  loop
    outcome := private.realign_transaction(txn);
    if outcome = 'fixed' then fixed := fixed + 1; elsif outcome <> 'ok' then left_over := left_over + 1; end if;
  end loop;
  return jsonb_build_object('fixed', fixed, 'needs_review', left_over);
end
$$;
revoke all on function public.realign_expenses() from public, anon;
grant execute on function public.realign_expenses() to authenticated;

-- Re-split logged CODB bills by their month (Patrick approved, 2026-12-12).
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
