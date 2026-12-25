-- An expense that is already logged can be used as a CODB item's bill (Patrick
-- 2026-12-25: the OpenAI and Anthropic receipts were already logged as ordinary
-- expenses). The expense itself becomes the month's payment: same date, amount,
-- account, business and receipt, in the item's category. Nothing is logged twice.

-- Expenses that look like a CODB item's bill (its vendor is named on the expense or
-- its receipt) but aren't logged on the item. same_amount_payment is a payment the
-- item already has that month for the same amount: probably the same bill, twice.
create function public.codb_expense_matches()
returns table (detail_id uuid, bill_id uuid, bill_name text, period_month date, paid_on date, amount_minor bigint,
               label text, entity_id uuid, has_receipt boolean, month_has_bill boolean,
               same_amount_payment uuid, same_amount_has_bill boolean)
language sql stable security definer
set search_path = ''
as $$
  with bill as (
    select b.*, case when concat_ws(' ', b.name, b.vendor) ~* 'open\s*ai|chat\s*gpt' then 'openai|chatgpt'
                     when concat_ws(' ', b.name, b.vendor) ~* 'anthropic|claude' then 'anthropic|claude'
                     else nullif(regexp_replace(lower(b.vendor), '[^a-z0-9]', '', 'g'), '') end as pattern
      from public.shared_bills b
     where b.status <> 'ended' and public.can_manage_shared_bill(b.id)
  ), spent as (
    select d.id, d.entity_id, d.receipt_document_id, t.transaction_date, abs(t.amount_minor) as amount,
           coalesce(nullif(d.vendor, ''), nullif(t.payee, ''), t.description) as label,
           regexp_replace(lower(concat_ws(' ', d.vendor, t.payee, t.description, doc.title,
             (select string_agg(v.file_name, ' ') from public.document_versions v where v.document_id = doc.id))), '[^a-z0-9]', '', 'g') as words
      from public.expense_details d
      join public.source_transactions t on t.id = d.source_transaction_id
      left join public.documents doc on doc.id = d.receipt_document_id
     where d.status = 'posted' and t.amount_minor < 0 and public.has_entity_role(d.entity_id, 'accountant')
       and not exists (select 1 from public.shared_bill_payments p where p.source_transaction_id = t.id)
       and not exists (select 1 from public.expense_details x where x.source_transaction_id = t.id and x.status = 'posted' and x.id <> d.id)
       and not exists (select 1 from public.trip_days x where x.expense_detail_id = d.id)
       and not exists (select 1 from public.trip_items x where x.expense_detail_id = d.id)
  )
  select distinct on (s.transaction_date, s.id)
         s.id, b.id, b.name, date_trunc('month', s.transaction_date)::date, s.transaction_date, s.amount, s.label, s.entity_id,
         s.receipt_document_id is not null,
         exists (select 1 from public.shared_bill_payments p where p.bill_id = b.id and p.voided_at is null
                   and p.period_month = date_trunc('month', s.transaction_date)::date),
         same.payment_id, coalesce(same.has_bill, false)
    from spent s
    join bill b on length(b.pattern) >= 4 and s.words ~ b.pattern
    left join lateral (
      select p.payment_id, p.has_bill from public.shared_bill_payment_status p
       where p.bill_id = b.id and p.voided_at is null and p.amount_minor = s.amount
         and p.period_month = date_trunc('month', s.transaction_date)::date
       order by p.has_bill, p.paid_on limit 1) same on true
   order by s.transaction_date, s.id, b.created_at, b.id
$$;
revoke all on function public.codb_expense_matches() from public, anon;
grant execute on function public.codb_expense_matches() to authenticated;

-- Makes a logged expense the item's bill for a month (the month it was paid unless
-- another is given). p_replace is a payment already on the item for the same bill,
-- which is removed so the month isn't counted twice.
create function public.use_expense_as_bill(p_detail uuid, p_bill uuid, p_period date default null, p_replace uuid default null)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  d public.expense_details;
  t public.source_transactions;
  b public.shared_bills;
  covers date;
  cat uuid;
  payment uuid;
begin
  select * into d from public.expense_details where id = p_detail and status = 'posted';
  if d.id is null or not public.has_entity_role(d.entity_id, 'accountant') then
    raise exception 'Expense not found or not accessible' using errcode = 'no_data_found';
  end if;
  select * into b from public.shared_bills where id = p_bill;
  if b.id is null or not public.can_manage_shared_bill(p_bill) then
    raise exception 'Shared bill not found or not accessible' using errcode = 'no_data_found';
  end if;
  select * into t from public.source_transactions where id = d.source_transaction_id;
  if t.amount_minor >= 0
     or exists (select 1 from public.expense_details x where x.source_transaction_id = t.id and x.status = 'posted' and x.id <> d.id)
     or exists (select 1 from public.trip_days x where x.expense_detail_id = d.id)
     or exists (select 1 from public.trip_items x where x.expense_detail_id = d.id) then
    raise exception 'A split receipt or a trip cost can''t be used as a bill' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.shared_bill_payments where source_transaction_id = t.id) then
    raise exception 'This expense is already logged as a bill' using errcode = 'unique_violation';
  end if;

  covers := date_trunc('month', coalesce(p_period, t.transaction_date))::date;
  if p_replace is not null then
    if not exists (select 1 from public.shared_bill_payments where id = p_replace and bill_id = b.id
                      and period_month = covers and voided_at is null) then
      raise exception 'The bill to replace is not on this item for that month' using errcode = 'check_violation';
    end if;
    perform public.void_shared_bill_payment(p_replace);
  end if;

  -- Into the item's category, for the same business.
  select a.id into cat from public.accounts a
   where a.entity_id = d.entity_id and a.code = b.category_code and a.account_type = 'expense' and a.is_active limit 1;
  if cat is null then
    raise exception 'That business has no category with code %', b.category_code using errcode = 'check_violation';
  end if;
  if cat <> d.expense_account_id then
    perform set_config('cc.rule_date', (covers + interval '1 month' - interval '1 day')::date::text, true);
    perform public.edit_expense(d.id, d.entity_id, cat, d.product_id, d.vendor, d.owner_treatment, d.notes);
    perform set_config('cc.rule_date', '', true);
  end if;

  insert into public.shared_bill_payments (bill_id, paid_on, amount_minor, source_transaction_id, period_month)
  values (b.id, t.transaction_date, abs(t.amount_minor), t.id, covers)
  returning id into payment;
  if p_replace is not null then
    update public.shared_bill_payments set replaced_by = payment where id = p_replace;
  end if;
  -- Old bills don't move the due date; paying the one that is due does.
  update public.shared_bills
     set tracked_since = least(tracked_since, covers),
         next_due_date = case when p_replace is null and next_due_date <= t.transaction_date + 10
                              then coalesce(private.next_due(greatest(next_due_date, t.transaction_date - 10), billing_frequency), next_due_date)
                              else next_due_date end
   where id = b.id;
  return payment;
end
$$;
revoke all on function public.use_expense_as_bill(uuid, uuid, date, uuid) from public, anon;
grant execute on function public.use_expense_as_bill(uuid, uuid, date, uuid) to authenticated;

-- Move the OpenAI and Anthropic ones now. Months that already had a bill on the item
-- are left for Patrick to decide on the CODB page, so nothing is doubled or dropped.
do $$
declare
  owner_id uuid;
  m record;
begin
  select user_id into owner_id from public.portfolio_owners order by user_id limit 1;
  if owner_id is null then
    return;
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  for m in
    select x.* from public.codb_expense_matches() x join public.shared_bills b on b.id = x.bill_id
     where concat_ws(' ', b.name, b.vendor) ~* 'open\s*ai|chat\s*gpt|anthropic|claude' and not x.month_has_bill
     order by x.paid_on, x.detail_id
  loop
    -- The same amount twice in a month may be one bill logged twice: move only the first.
    continue when exists (select 1 from public.shared_bill_payments p where p.bill_id = m.bill_id and p.voided_at is null
                             and p.period_month = m.period_month and p.amount_minor = m.amount_minor);
    begin
      perform public.use_expense_as_bill(m.detail_id, m.bill_id);
    exception when others then
      raise warning 'An expense could not be moved to its CODB item: %', sqlerrm;
    end;
  end loop;
  perform set_config('request.jwt.claims', '', true);
end
$$;
