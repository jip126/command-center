-- CODB (cost of doing business), Patrick 2026-12-11: each shared bill is a
-- cost item; every month's bill is logged against its month and the bill
-- itself attached. Missing months and missing attachments raise alerts.

alter table public.shared_bill_payments add column period_month date;
update public.shared_bill_payments set period_month = date_trunc('month', paid_on)::date;
alter table public.shared_bill_payments alter column period_month set not null,
  add constraint shared_bill_payments_period_first check (extract(day from period_month) = 1);
create index shared_bill_payments_period_idx on public.shared_bill_payments (bill_id, period_month);

-- Each payment, with whether a copy of the bill is attached to its expense.
create view public.shared_bill_payment_status with (security_invoker = true) as
select p.id as payment_id, p.bill_id, p.period_month, p.paid_on, p.amount_minor, p.source_transaction_id, p.voided_at,
       exists (select 1 from public.expense_details d where d.source_transaction_id = p.source_transaction_id
                 and d.status = 'posted' and d.receipt_document_id is not null) as has_bill
  from public.shared_bill_payments p;
revoke all on public.shared_bill_payment_status from anon;
grant select on public.shared_bill_payment_status to authenticated;

drop function public.pay_shared_bill(uuid, date, bigint, uuid, text);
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
  select string_agg(e.legal_name, ', ') into missing
    from public.shared_bill_members m join public.legal_entities e on e.id = m.entity_id
   where m.bill_id = b.id
     and not exists (select 1 from public.accounts a where a.entity_id = m.entity_id and a.code = b.category_code
                       and a.account_type = 'expense' and a.is_active);
  if missing is not null then
    raise exception '% has no category with code %', missing, b.category_code using errcode = 'check_violation';
  end if;

  with m as (
    select m.entity_id, p_amount_minor::numeric * m.weight / sum(m.weight) over () as exact
      from public.shared_bill_members m where m.bill_id = b.id
  ), f as (
    select entity_id, floor(exact)::bigint as base, exact - floor(exact) as frac from m
  ), r as (
    select f.*, row_number() over (order by frac desc, entity_id) as rn,
           p_amount_minor - sum(base) over () as leftover
      from f
  )
  select jsonb_agg(jsonb_build_object(
           'entity', r.entity_id,
           'expense_account', (select a.id from public.accounts a where a.entity_id = r.entity_id and a.code = b.category_code),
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


create or replace function public.refresh_notifications()
returns int
language plpgsql
set search_path = ''
as $$
declare
  added int;
begin
  if auth.uid() is null then
    return 0;
  end if;
  with candidates as (
    select r.entity_id, 'registration' as kind,
           coalesce(nullif(r.name, ''), r.kind) || ' due ' || to_char(coalesce(r.due_date, r.renewal_date), 'Mon FMDD') as title,
           '/b/' || r.entity_id || '/registrations' as link, coalesce(r.due_date, r.renewal_date) as due_date,
           'registration:' || r.id || ':' || coalesce(r.due_date, r.renewal_date) as dedupe_key
      from public.jurisdiction_registrations r
     where coalesce(r.due_date, r.renewal_date) between current_date and current_date + 30
    union all
    select s.entity_id, 'subscription', s.vendor || ' renews ' || to_char(s.next_renewal_date, 'Mon FMDD'),
           '/b/' || s.entity_id || '/subscriptions', s.next_renewal_date,
           'subscription:' || s.id || ':' || s.next_renewal_date
      from public.subscriptions s
     where s.status in ('active', 'trial') and s.next_renewal_date between current_date and current_date + 7
    union all
    select null::uuid, 'shared_bill', b.name || ' due ' || to_char(b.next_due_date, 'Mon FMDD'),
           '/codb', b.next_due_date,
           'shared_bill:' || b.id || ':' || b.next_due_date
      from public.shared_bills b
     where b.status = 'active' and b.next_due_date <= current_date + 7
    union all
    -- CODB: last month's bill not logged (monthly bills tracked since before last month ended).
    select null::uuid, 'codb_missing',
           b.name || ': ' || trim(to_char(current_date - interval '1 month', 'FMMonth')) || ' bill not logged',
           '/codb', date_trunc('month', current_date)::date,
           'codb_missing:' || b.id || ':' || to_char(current_date - interval '1 month', 'YYYY-MM')
      from public.shared_bills b
     where b.status = 'active' and b.billing_frequency = 'monthly'
       and b.created_at < date_trunc('month', current_date)
       and not exists (select 1 from public.shared_bill_payments p where p.bill_id = b.id and p.voided_at is null
                         and p.period_month = (date_trunc('month', current_date) - interval '1 month')::date)
    union all
    -- CODB: a logged bill with no copy of the bill attached (recent months).
    select null::uuid, 'codb_attach',
           b.name || ': attach the ' || trim(to_char(s.period_month, 'FMMonth')) || ' bill',
           '/codb', s.period_month,
           'codb_attach:' || s.payment_id
      from public.shared_bill_payment_status s join public.shared_bills b on b.id = s.bill_id
     where s.voided_at is null and not s.has_bill and s.paid_on < current_date - 2
       and s.period_month >= (date_trunc('month', current_date) - interval '2 months')::date
    union all
    select d.entity_id, 'document', d.title || ' expires ' || to_char(d.expires_on, 'Mon FMDD'),
           '/b/' || d.entity_id || '/documents', d.expires_on,
           'document:' || d.id || ':' || d.expires_on
      from public.documents d
     where d.archived_at is null and d.expires_on between current_date and current_date + 30
    union all
    select t.entity_id, 'task',
           t.title || case when t.due_date < current_date then ' is overdue' else ' due ' || to_char(t.due_date, 'Mon FMDD') end,
           '/b/' || t.entity_id || '/blockers', t.due_date,
           'task:' || t.id || ':' || t.due_date
      from public.tasks t
     where t.status in ('not_started', 'in_progress', 'blocked') and t.due_date <= current_date + 7
    union all
    -- Backups: overdue when no successful backup in 8 days (only portfolio owners can see backup history).
    select null::uuid, 'backup',
           case when b.last_ok is null then 'No backup has completed yet' else 'Last backup was ' || to_char(b.last_ok, 'Mon FMDD') end,
           '/settings', current_date, 'backup:' || current_date
      from (select max(finished_at)::date as last_ok from public.backup_runs where status = 'ok') b
     where public.is_portfolio_owner()
       and exists (select 1 from public.backup_settings)
       and (b.last_ok is null or b.last_ok < current_date - 8)
  )
  insert into public.notifications (user_id, entity_id, kind, title, link, due_date, dedupe_key)
  select auth.uid(), c.entity_id, c.kind, c.title, c.link, c.due_date, c.dedupe_key from candidates c
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics added = row_count;
  return added;
end
$$;
