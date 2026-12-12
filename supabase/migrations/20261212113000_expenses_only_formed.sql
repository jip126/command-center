-- Expenses go only to businesses that existed on the expense date (Patrick 2026-12-12).
-- A business exists from its formation date on. One with no formation date yet
-- (not formed) cannot take an expense. Shared costs (split expenses, CODB bills,
-- card purchases routed as shared) are divided only among the businesses that
-- existed that day. Expenses already logged are realigned: their entries are
-- reversed and posted again (the reversal pairs stay hidden, as for any edit).

-- ---------------------------------------------------------------------------
-- Who existed on a date
-- ---------------------------------------------------------------------------
create function private.existed_on(p_entity uuid, p_date date)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.legal_entities e
                  where e.id = p_entity and e.formation_date is not null and e.formation_date <= p_date)
$$;

-- Businesses that could share a cost on a date: formed by then and not winding down.
create function private.sharers_on(p_date date)
returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  select e.id from public.legal_entities e
   where e.formation_date is not null and e.formation_date <= p_date
     and e.stage::text not in ('closing', 'closed')
$$;

-- ---------------------------------------------------------------------------
-- The rule, enforced wherever an expense is posted
-- ---------------------------------------------------------------------------
create function private.expense_needs_formed_business()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  e public.legal_entities;
  d date;
begin
  if new.status <> 'posted' then
    return new;
  end if;
  select transaction_date into d from public.source_transactions where id = new.source_transaction_id;
  if private.existed_on(new.entity_id, d) then
    return new;
  end if;
  select * into e from public.legal_entities where id = new.entity_id;
  if e.formation_date is null then
    raise exception '% has no formation date yet, so it can''t take expenses. Add its formation date on its Company tab, or choose another business.',
      e.legal_name using errcode = 'check_violation';
  end if;
  raise exception '% was formed on %, so it can''t take an expense dated %.',
    e.legal_name, to_char(e.formation_date, 'FMMon FMDD, YYYY'), to_char(d, 'FMMon FMDD, YYYY') using errcode = 'check_violation';
end
$$;
create trigger expense_details_formed before insert on public.expense_details
  for each row execute function private.expense_needs_formed_business();

-- ---------------------------------------------------------------------------
-- CODB bills: split among the bill's businesses that existed on the date paid.
-- If none of them existed yet, every business that existed then shares it.
-- ---------------------------------------------------------------------------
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
  missing text;
  memo text;
  sharers jsonb;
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

  select jsonb_agg(jsonb_build_object('entity', m.entity_id, 'weight', m.weight)) into sharers
    from public.shared_bill_members m
   where m.bill_id = b.id and private.existed_on(m.entity_id, p_date);
  if sharers is null then
    select jsonb_agg(jsonb_build_object('entity', s, 'weight', 1)) into sharers
      from private.sharers_on(p_date) s
     where public.has_entity_role(s, 'accountant');
  end if;
  if sharers is null then
    raise exception 'No business had been formed yet on %, so this bill can''t be assigned to one.',
      to_char(p_date, 'FMMon FMDD, YYYY') using errcode = 'check_violation';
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
           p_amount_minor::numeric * (s ->> 'weight')::numeric / sum((s ->> 'weight')::numeric) over () as exact
      from jsonb_array_elements(sharers) s
  ), f as (
    select entity_id, floor(exact)::bigint as base, exact - floor(exact) as frac from m
  ), r as (
    select f.*, row_number() over (order by frac desc, entity_id) as rn,
           p_amount_minor - sum(base) over () as leftover
      from f
  )
  select jsonb_agg(jsonb_build_object(
           'entity', r.entity_id,
           'expense_account', (select a.id from public.accounts a where a.entity_id = r.entity_id and a.code = b.category_code
                                 and a.account_type = 'expense' and a.is_active order by a.code limit 1),
           'amount_minor', (r.base + case when r.rn <= r.leftover then 1 else 0 end)::text) order by r.rn)
    into lines
    from r
   where r.base + case when r.rn <= r.leftover then 1 else 0 end > 0;
  n := coalesce(jsonb_array_length(lines), 0);
  if n = 0 then
    raise exception 'Choose at least one business to share this bill' using errcode = 'check_violation';
  end if;

  memo := b.name || ' (' || trim(to_char(coalesce(p_period, p_date), 'FMMonth YYYY')) || ')';
  if n = 1 then
    details := array[public.record_manual_expense(acct, p_date, p_amount_minor, memo, (lines -> 0 ->> 'entity')::uuid,
                 (lines -> 0 ->> 'expense_account')::uuid, null, b.vendor, p_owner_treatment, null, null, true)];
  else
    details := public.record_split_expense(acct, p_date, memo, lines, b.vendor, p_owner_treatment);
  end if;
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

-- ---------------------------------------------------------------------------
-- Card purchases: "Shared" with no list means every business that existed on
-- the purchase date. A chosen list is checked by the rule above.
-- ---------------------------------------------------------------------------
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
     where (case when p_entities is null then le.id in (select private.sharers_on(t.transaction_date)) else le.id = any (p_entities) end)
       and public.has_entity_role(le.id, 'accountant');
    if n = 0 then
      if p_entities is null then
        raise exception 'No business had been formed yet on %, so this purchase can''t be assigned to one.',
          to_char(t.transaction_date, 'FMMon FMDD, YYYY') using errcode = 'check_violation';
      end if;
      raise exception 'Choose at least one business to share it' using errcode = 'check_violation';
    end if;
    base := total / n;
    rem := total % n;
    for e in
      select le.id, le.legal_name
        from public.legal_entities le
       where (case when p_entities is null then le.id in (select private.sharers_on(t.transaction_date)) else le.id = any (p_entities) end)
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
revoke all on function public.route_card_purchase(uuid, text, text, text, uuid[]) from public, anon;
grant execute on function public.route_card_purchase(uuid, text, text, text, uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- Expenses that credit a business before it existed
-- ---------------------------------------------------------------------------
create view public.expenses_before_formation with (security_invoker = true) as
select d.id as expense_detail_id, d.source_transaction_id, d.entity_id, e.legal_name, e.formation_date,
       t.transaction_date, coalesce(d.amount_minor, abs(t.amount_minor)) as amount_minor,
       coalesce(nullif(d.vendor, ''), nullif(t.payee, ''), t.description) as label,
       (exists (select 1 from public.trip_days td where td.expense_detail_id = d.id)
        or exists (select 1 from public.trip_items ti where ti.expense_detail_id = d.id)) as on_trip
  from public.expense_details d
  join public.source_transactions t on t.id = d.source_transaction_id
  join public.legal_entities e on e.id = d.entity_id
 where d.status = 'posted'
   and (e.formation_date is null or e.formation_date > t.transaction_date);
grant select on public.expenses_before_formation to authenticated;

-- Moves one transaction's shares off businesses that didn't exist yet.
--   * Lines for businesses that existed stay as they are.
--   * Each other line is divided among the businesses that existed, in proportion
--     to what they already carry (so CODB weights and even splits are kept).
--   * A shared cost where none of its businesses existed yet goes evenly to every
--     business that existed that day.
-- A cost that belonged to one business only, or a trip cost, is left for a person
-- to reassign. Returns 'fixed', 'ok' (nothing to do) or why it was left.
create function private.realign_transaction(p_txn uuid)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  t public.source_transactions;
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
begin
  select * into t from public.source_transactions where id = p_txn;
  if not exists (select 1 from public.expense_details d where d.source_transaction_id = t.id and d.status = 'posted'
                   and not private.existed_on(d.entity_id, t.transaction_date)) then
    return 'ok';
  end if;
  if exists (select 1 from public.expense_details d where d.source_transaction_id = t.id and d.status = 'posted'
               and (exists (select 1 from public.trip_days where expense_detail_id = d.id)
                    or exists (select 1 from public.trip_items where expense_detail_id = d.id))) then
    return 'trip';
  end if;
  select * into first_detail from public.expense_details
   where source_transaction_id = t.id and status = 'posted' order by line_no limit 1;

  is_shared := (select count(distinct entity_id) from public.expense_details where source_transaction_id = t.id and status = 'posted') > 1
            or coalesce(t.routed_to = 'shared', false)
            or exists (select 1 from public.shared_bill_payments p where p.source_transaction_id = t.id);

  -- Who takes the moved amounts, and with what weight.
  select jsonb_agg(jsonb_build_object('entity', x.entity_id, 'weight', x.amt)) into targets
    from (select d.entity_id, sum(coalesce(d.amount_minor, abs(t.amount_minor))) as amt
            from public.expense_details d
           where d.source_transaction_id = t.id and d.status = 'posted' and private.existed_on(d.entity_id, t.transaction_date)
           group by d.entity_id) x;
  if targets is null then
    if not is_shared then
      return 'one_business';
    end if;
    select jsonb_agg(jsonb_build_object('entity', s, 'weight', 1)) into targets from private.sharers_on(t.transaction_date) s;
    if targets is null then
      return 'no_business_yet';
    end if;
  end if;

  -- Lines that stay.
  for bad in
    select d.entity_id, d.expense_account_id, coalesce(d.amount_minor, abs(t.amount_minor)) as amt
      from public.expense_details d
     where d.source_transaction_id = t.id and d.status = 'posted' and private.existed_on(d.entity_id, t.transaction_date)
  loop
    key := bad.entity_id || '|' || bad.expense_account_id;
    merged := merged || jsonb_build_object(key, coalesce((merged ->> key)::bigint, 0) + bad.amt);
  end loop;

  -- Lines that move.
  for bad in
    select d.entity_id, a.code, coalesce(d.amount_minor, abs(t.amount_minor)) as amt
      from public.expense_details d join public.accounts a on a.id = d.expense_account_id
     where d.source_transaction_id = t.id and d.status = 'posted' and not private.existed_on(d.entity_id, t.transaction_date)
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
  select string_agg(distinct d.notes, '; ') into notes
    from public.expense_details d where d.source_transaction_id = t.id and d.status = 'posted' and nullif(d.notes, '') is not null;

  perform public.reshare_expense(first_detail.id, lines, first_detail.vendor, first_detail.owner_treatment, notes);
  return 'fixed';
end
$$;
revoke all on function private.realign_transaction(uuid) from public, anon, authenticated;

-- Realigns every expense the caller can reach. Returns how many were fixed and
-- how many still need a person to choose a business.
-- Security definer only to reach the private helper; each change goes through
-- reshare_expense, which checks the caller's access to every business involved.
create function public.realign_expenses()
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
  loop
    outcome := private.realign_transaction(txn);
    if outcome = 'fixed' then fixed := fixed + 1; elsif outcome <> 'ok' then left_over := left_over + 1; end if;
  end loop;
  return jsonb_build_object('fixed', fixed, 'needs_review', left_over);
end
$$;
revoke all on function public.realign_expenses() from public, anon;
grant execute on function public.realign_expenses() to authenticated;

-- ---------------------------------------------------------------------------
-- Realign what is already logged, acting as the portfolio owner (Patrick
-- approved adjusting every logged expense, 2026-12-12).
-- ---------------------------------------------------------------------------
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
