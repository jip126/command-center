-- CODB follow-up (Patrick 2026-12-11): electricity, heating and air become
-- separate items, and each item has a "tracked since" month (gaps from then on
-- are flagged), so past bills back to March 2026 can be logged and checked.
-- (Renamed from 20261211005000, which another migration already used; safe to re-run.)

update public.chart_template_accounts set name = 'Utilities: electricity'
 where template_code = 'small_business' and code = '7440';
insert into public.chart_template_accounts (template_code, code, name, subtype) values
  ('small_business', '7460', 'Utilities: heating (gas, oil or propane)', 'utilities'),
  ('small_business', '7470', 'Utilities: air conditioning and HVAC service', 'utilities')
on conflict (template_code, code) do nothing;

-- Rename only the untouched starter account, not one the user renamed.
update public.accounts set name = 'Utilities: electricity'
 where code = '7440' and name = 'Utilities: electricity, heating and air';
insert into public.accounts (entity_id, code, name, account_type, subtype, currency)
select e.id, t.code, t.name, 'expense', t.subtype, e.base_currency
  from public.legal_entities e
  cross join public.chart_template_accounts t
 where t.template_code = 'small_business' and t.code in ('7460', '7470')
   and not exists (select 1 from public.accounts a where a.entity_id = e.id and a.code = t.code);

update public.shared_bills set name = 'Electricity' where name = 'Electricity, heating and air';

alter table public.shared_bills
  add column if not exists tracked_since date not null default date_trunc('month', current_date)::date
    check (extract(day from tracked_since) = 1);
-- Items set up so far: Patrick is catching up on bills back to March 2026.
update public.shared_bills set tracked_since = '2026-03-01';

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
       and b.tracked_since < date_trunc('month', current_date)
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
