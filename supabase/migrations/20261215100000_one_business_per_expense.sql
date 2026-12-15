-- Every expense belongs to exactly one business (Patrick 2026-12-15). Nothing is
-- split or shared across businesses any more, CODB bills included:
--   * a split expense may still have several lines (categories), but all for one business;
--   * a CODB item has one business, and each payment goes to one business
--     (the item's, unless another is picked when it is logged);
--   * a card purchase is routed to one business ("Shared" is gone).
-- Expenses already logged across several businesses are moved to one of the
-- businesses on them that existed at the time, picked at random (Patrick: "just
-- pick one, it doesn't matter"). Entries are reversed and posted again; the
-- reversal pairs stay hidden, as for any edit.

-- ---------------------------------------------------------------------------
-- Splits: lines must all be for one business
-- ---------------------------------------------------------------------------
create or replace function public.post_split_expense(
  p_transaction uuid, p_lines jsonb, p_vendor text default null, p_owner_treatment text default null
)
returns uuid[] language plpgsql security definer set search_path = '' as $$
declare
  t public.source_transactions;
  total bigint;
  r jsonb;
  i smallint := 0;
  out uuid[] := '{}';
begin
  select * into t from public.source_transactions where id = p_transaction;
  if t.id is null or not public.can_access_financial_account(t.financial_account_id, 'accountant') then
    raise exception 'Transaction not found or not accessible' using errcode = 'no_data_found';
  end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) < 2 then
    raise exception 'A split needs at least two lines' using errcode = 'check_violation';
  end if;
  if (select count(distinct x ->> 'entity') from jsonb_array_elements(p_lines) x) > 1 then
    raise exception 'An expense belongs to one business. Put every line on the same business.' using errcode = 'check_violation';
  end if;
  select sum((x ->> 'amount_minor')::bigint) into total from jsonb_array_elements(p_lines) x;
  if total is distinct from abs(t.amount_minor) then
    raise exception 'The lines add up to %, but the transaction is %', total, abs(t.amount_minor) using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.expense_details where source_transaction_id = t.id and status = 'posted') then
    raise exception 'This transaction is already posted as an expense' using errcode = 'unique_violation';
  end if;
  for r in select * from jsonb_array_elements(p_lines) loop
    i := i + 1;
    out := out || private.post_expense_part(t.id, (r ->> 'entity')::uuid, (r ->> 'expense_account')::uuid,
                    nullif(r ->> 'product', '')::uuid, p_vendor, p_owner_treatment, null, r ->> 'notes', false,
                    (r ->> 'amount_minor')::bigint, i);
  end loop;
  return out;
end $$;

-- ---------------------------------------------------------------------------
-- CODB: one business per payment
-- ---------------------------------------------------------------------------
-- The business a CODB payment goes to: the one picked, else the item's business if
-- it was formed by the end of the month covered, else the first business (by name)
-- formed by then (or the first business formed, for months before any).
drop function if exists private.bill_lines(uuid, bigint, date);
create function private.bill_business(p_bill uuid, p_on date, p_entity uuid default null)
returns uuid
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    p_entity,
    (select m.entity_id from public.shared_bill_members m join public.legal_entities e on e.id = m.entity_id
      where m.bill_id = p_bill and private.existed_on(m.entity_id, p_on)
      order by regexp_replace(lower(e.legal_name), '^(the|a|an)\s+', ''), e.id limit 1),
    (select s from private.sharers_on(p_on) s join public.legal_entities e on e.id = s
      order by regexp_replace(lower(e.legal_name), '^(the|a|an)\s+', ''), e.id limit 1))
$$;
revoke all on function private.bill_business(uuid, date, uuid) from public, anon;
grant execute on function private.bill_business(uuid, date, uuid) to authenticated;

drop function if exists public.pay_shared_bill(uuid, date, bigint, uuid, text, date);
create function public.pay_shared_bill(
  p_bill uuid, p_date date, p_amount_minor bigint, p_account uuid default null, p_owner_treatment text default null,
  p_period date default null, p_entity uuid default null
)
returns uuid language plpgsql set search_path = '' as $$
declare
  b public.shared_bills;
  acct uuid;
  ent uuid;
  cat uuid;
  detail uuid;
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
  ent := private.bill_business(b.id, covers, p_entity);
  if ent is null then
    raise exception 'No business had been formed yet by %, so this bill can''t be assigned to one.',
      to_char(covers, 'FMMonth YYYY') using errcode = 'check_violation';
  end if;
  if not public.has_entity_role(ent, 'accountant') then
    raise exception 'You cannot post to this business' using errcode = 'insufficient_privilege';
  end if;
  select a.id into cat from public.accounts a
   where a.entity_id = ent and a.code = b.category_code and a.account_type = 'expense' and a.is_active
   order by a.code limit 1;
  if cat is null then
    raise exception '% has no category with code %', (select legal_name from public.legal_entities where id = ent), b.category_code
      using errcode = 'check_violation';
  end if;

  memo := b.name || ' (' || trim(to_char(coalesce(p_period, p_date), 'FMMonth YYYY')) || ')';
  perform set_config('cc.rule_date', covers::text, true);
  detail := public.record_manual_expense(acct, p_date, p_amount_minor, memo, ent, cat, null, b.vendor, p_owner_treatment,
                                         null, null, true);
  perform set_config('cc.rule_date', '', true);
  select source_transaction_id into txn from public.expense_details where id = detail;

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
revoke all on function public.pay_shared_bill(uuid, date, bigint, uuid, text, date, uuid) from public, anon;
grant execute on function public.pay_shared_bill(uuid, date, bigint, uuid, text, date, uuid) to authenticated;

-- Changing a logged bill keeps its business unless another is picked.
drop function if exists public.update_shared_bill_payment(uuid, date, bigint, uuid, text, date);
create function public.update_shared_bill_payment(
  p_payment uuid, p_date date, p_amount_minor bigint, p_account uuid, p_owner_treatment text default null,
  p_period date default null, p_entity uuid default null
)
-- Security definer only to mark the old payment replaced; every step checks the caller (auth.uid()).
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  old public.shared_bill_payments;
  due date;
  docs jsonb;
  fresh uuid;
  txn uuid;
  was uuid;
  d record;
begin
  select * into old from public.shared_bill_payments where id = p_payment and voided_at is null;
  if old.id is null or not public.can_manage_shared_bill(old.bill_id) then
    raise exception 'Payment not found or not accessible' using errcode = 'no_data_found';
  end if;
  select entity_id into was from public.expense_details
   where source_transaction_id = old.source_transaction_id and status = 'posted' order by line_no limit 1;
  -- The attached bill, per business, to carry over.
  -- (keyed by the business the document is filed under, which attach_receipt requires)
  select coalesce(jsonb_object_agg(doc.entity_id::text, x.receipt_document_id), '{}'::jsonb) into docs
    from public.expense_details x join public.documents doc on doc.id = x.receipt_document_id
   where x.source_transaction_id = old.source_transaction_id and x.status = 'posted';
  -- Editing is not a new payment, so the next due date stays where it was.
  select next_due_date into due from public.shared_bills where id = old.bill_id;

  perform public.void_shared_bill_payment(old.id);
  fresh := public.pay_shared_bill(old.bill_id, p_date, p_amount_minor, p_account, p_owner_treatment,
                                  coalesce(p_period, old.period_month), coalesce(p_entity, was));
  update public.shared_bills set next_due_date = due where id = old.bill_id;
  update public.shared_bill_payments set replaced_by = fresh where id = old.id;

  select source_transaction_id into txn from public.shared_bill_payments where id = fresh;
  for d in select id, entity_id from public.expense_details where source_transaction_id = txn and status = 'posted' loop
    if docs ? d.entity_id::text then
      perform public.attach_receipt(d.id, (docs ->> d.entity_id::text)::uuid);
    end if;
  end loop;
  return fresh;
end $$;
revoke all on function public.update_shared_bill_payment(uuid, date, bigint, uuid, text, date, uuid) from public, anon;
grant execute on function public.update_shared_bill_payment(uuid, date, bigint, uuid, text, date, uuid) to authenticated;

-- Payments say which business they went to (entity_id appended at the end).
create or replace view public.shared_bill_payment_status with (security_invoker = true) as
select p.id as payment_id, p.bill_id, p.period_month, p.paid_on, p.amount_minor, p.source_transaction_id, p.voided_at,
       exists (select 1 from public.expense_details d where d.source_transaction_id = p.source_transaction_id
                 and d.status = 'posted' and d.receipt_document_id is not null) as has_bill,
       p.replaced_by,
       t.financial_account_id,
       (select d.owner_treatment from public.expense_details d where d.source_transaction_id = p.source_transaction_id
         order by d.line_no limit 1) as owner_treatment,
       (select d.receipt_document_id from public.expense_details d where d.source_transaction_id = p.source_transaction_id
           and d.status = 'posted' and d.receipt_document_id is not null
         order by d.line_no limit 1) as bill_document_id,
       (select d.entity_id from public.expense_details d where d.source_transaction_id = p.source_transaction_id
           and d.status = 'posted' order by d.line_no limit 1) as entity_id
  from public.shared_bill_payments p
  left join public.source_transactions t on t.id = p.source_transaction_id;

-- ---------------------------------------------------------------------------
-- Card purchases: one business each
-- ---------------------------------------------------------------------------
create or replace function public.route_card_purchase(p_transaction uuid, p_target text, p_code text,
                                                      p_vendor text default null, p_entities uuid[] default null)
returns uuid[] language plpgsql security invoker set search_path = '' as $$
declare
  t public.source_transactions;
  ent uuid;
  acct uuid;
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
  ent := case when p_target = 'shared' and cardinality(p_entities) = 1 then p_entities[1]
              when p_target = 'shared' or p_target is null or p_target = '' then null
              else p_target::uuid end;
  if ent is null then
    raise exception 'Choose one business for this purchase. Expenses aren''t shared across businesses.' using errcode = 'check_violation';
  end if;
  select id into acct from public.accounts
   where entity_id = ent and code = p_code and account_type = 'expense' and is_active;
  if acct is null then
    raise exception 'That business has no category with code %', p_code using errcode = 'check_violation';
  end if;
  out := array[public.post_expense(t.id, ent, acct, null, nullif(p_vendor, ''))];
  update public.source_transactions set routed_to = 'business', routed_at = now() where id = t.id;
  return out;
end $$;
revoke all on function public.route_card_purchase(uuid, text, text, text, uuid[]) from public, anon;
grant execute on function public.route_card_purchase(uuid, text, text, text, uuid[]) to authenticated;

-- Nothing is marked shared any more.
create or replace function public.mark_shared_expense(p_details uuid[])
returns void language sql security definer set search_path = '' as $$ select null::void $$;

-- ---------------------------------------------------------------------------
-- Moving a logged expense onto one business
-- ---------------------------------------------------------------------------
-- One transaction: if its lines span several businesses, or its business didn't
-- exist yet, every line moves to one business (same categories, by code):
--   * one of its businesses that existed on the date, at random;
--   * else, for a CODB bill or a cost that was shared, a business that existed
--     then, at random (the first business formed, for dates before any);
--   * a one-business cost whose business didn't exist yet is left for a person
--     ('one_business'), as before, unless no business existed at all.
-- Returns 'fixed', 'ok' (nothing to do) or why it was left.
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
  n_have int;
  target uuid;
  own_receipt uuid;
  bad record;
  acct uuid;
  merged jsonb := '{}'::jsonb;
  key text;
  lines jsonb;
  notes text;
  out uuid[];
begin
  select * into t from public.source_transactions where id = p_txn;
  on_date := private.rule_date(t.id);
  select * into first_detail from public.expense_details
   where source_transaction_id = t.id and status = 'posted' order by line_no limit 1;
  if first_detail.id is null then
    return 'ok';
  end if;
  select count(distinct entity_id) into n_have from public.expense_details where source_transaction_id = t.id and status = 'posted';
  if n_have = 1 and private.existed_on(first_detail.entity_id, on_date) then
    return 'ok';
  end if;
  if exists (select 1 from public.expense_details d where d.source_transaction_id = t.id and d.status = 'posted'
               and (exists (select 1 from public.trip_days where expense_detail_id = d.id)
                    or exists (select 1 from public.trip_items where expense_detail_id = d.id))) then
    return 'trip';
  end if;
  select * into pay from public.shared_bill_payments
   where source_transaction_id = t.id and voided_at is null order by created_at desc limit 1;

  select x.entity_id into target
    from (select distinct d.entity_id from public.expense_details d
           where d.source_transaction_id = t.id and d.status = 'posted' and private.existed_on(d.entity_id, on_date)) x
   order by random() limit 1;
  if target is null then
    if pay.id is null and n_have = 1 and coalesce(t.routed_to, '') <> 'shared'
       and exists (select 1 from public.legal_entities e where e.formation_date <= on_date) then
      return 'one_business';
    end if;
    select s into target from private.sharers_on(on_date) s order by random() limit 1;
    if target is null then
      return 'no_business_yet';
    end if;
  end if;

  -- Every line onto the target, merged by category.
  for bad in
    select d.entity_id, d.product_id, a.code, coalesce(d.amount_minor, abs(t.amount_minor)) as amt
      from public.expense_details d join public.accounts a on a.id = d.expense_account_id
     where d.source_transaction_id = t.id and d.status = 'posted'
     order by d.line_no
  loop
    select id into acct from public.accounts
     where entity_id = target and code = bad.code and account_type = 'expense' and is_active
     order by code limit 1;
    if acct is null then
      return 'no_category';
    end if;
    key := acct::text || '|' || coalesce(case when bad.entity_id = target then bad.product_id::text end, '');
    merged := merged || jsonb_build_object(key, coalesce((merged ->> key)::bigint, 0) + bad.amt);
  end loop;
  select jsonb_agg(jsonb_build_object('entity', target, 'expense_account', split_part(k, '|', 1),
                                      'product', nullif(split_part(k, '|', 2), ''), 'amount_minor', v) order by k)
    into lines
    from jsonb_each_text(merged) as m(k, v);

  select string_agg(distinct d.notes, '; ') into notes
    from public.expense_details d where d.source_transaction_id = t.id and d.status = 'posted' and nullif(d.notes, '') is not null;
  -- Keep a copy of the receipt or bill filed under the target business, if any line
  -- has one (older edits copied receipts across lines, so check the document's owner).
  select d.receipt_document_id into own_receipt
    from public.expense_details d join public.documents doc on doc.id = d.receipt_document_id
   where d.source_transaction_id = t.id and d.status = 'posted' and doc.entity_id = target
   order by d.line_no limit 1;

  if pay.id is not null then
    perform set_config('cc.rule_date', on_date::text, true);
  end if;
  out := public.reshare_expense(first_detail.id, lines, first_detail.vendor, first_detail.owner_treatment, notes);
  perform set_config('cc.rule_date', '', true);
  if own_receipt is not null then
    update public.expense_details set receipt_document_id = own_receipt where id = any (out);
    insert into public.document_links (document_id, entity_id, target_kind, target_id)
    select own_receipt, target, 'expense_detail', x from unnest(out) x
    on conflict (document_id, target_kind, target_id) do nothing;
  end if;
  update public.source_transactions set routed_to = 'business' where id = t.id and routed_to = 'shared';
  return 'fixed';
end
$$;
revoke all on function private.realign_transaction(uuid) from public, anon, authenticated;

-- Candidates: anything credited before its business existed, and anything still
-- spread over several businesses.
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
    select d.source_transaction_id from public.expense_details d
     where d.status = 'posted' and public.has_entity_role(d.entity_id, 'accountant')
     group by d.source_transaction_id having count(distinct d.entity_id) > 1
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
-- Move what is already logged, acting as the portfolio owner (Patrick asked for
-- it, 2026-12-15). Then each CODB item keeps one business: the one its latest
-- payment went to, or one of its businesses at random.
-- ---------------------------------------------------------------------------
do $$
declare
  owner_id uuid;
begin
  select user_id into owner_id from public.portfolio_owners order by user_id limit 1;
  if owner_id is not null then
    perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id, 'role', 'authenticated', 'aal', 'aal2')::text, true);
    perform public.realign_expenses();
    perform set_config('request.jwt.claims', '', true);
  end if;
end
$$;

update public.source_transactions set routed_to = 'business' where routed_to = 'shared';

create temp table bill_keep as
with latest as (
  select distinct on (p.bill_id) p.bill_id, s.entity_id
    from public.shared_bill_payments p
    join public.shared_bill_payment_status s on s.payment_id = p.id
   where p.voided_at is null and p.replaced_by is null and s.entity_id is not null
   order by p.bill_id, p.period_month desc, p.paid_on desc, p.created_at desc
), anyone as (
  select distinct on (m.bill_id) m.bill_id, m.entity_id from public.shared_bill_members m order by m.bill_id, random()
)
select b.id as bill_id, coalesce(l.entity_id, a.entity_id) as entity_id
  from public.shared_bills b
  left join latest l on l.bill_id = b.id
  left join anyone a on a.bill_id = b.id;

insert into public.shared_bill_members (bill_id, entity_id, weight)
select bill_id, entity_id, 1 from bill_keep where entity_id is not null
on conflict (bill_id, entity_id) do nothing;
delete from public.shared_bill_members m
 using bill_keep k
 where k.bill_id = m.bill_id and k.entity_id is not null and m.entity_id <> k.entity_id;
drop table bill_keep;

update public.shared_bill_members set weight = 1 where weight <> 1;
update public.shared_bills set split_method = 'equal' where split_method <> 'equal';
create unique index if not exists shared_bill_members_one_business on public.shared_bill_members (bill_id);
