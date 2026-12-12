-- Patrick 2026-12-12: changed or removed entries (an original and the reversal
-- that cancels it) stay in the books for the audit trail but are left out of
-- reports and CPA exports, which show only what is current. The pair nets to
-- zero, so balances are unchanged; only the noise goes.
-- Also: CODB items can be marked as not coming with a bill to attach (rent).

-- ledger_lines gains is_voided (appended column).
create or replace view public.ledger_lines with (security_invoker = true) as
select e.entity_id, e.id as entry_id, e.entry_date, e.memo as entry_memo, e.source_type,
       e.reverses_entry_id, l.id as line_id, l.line_no, l.account_id, a.code as account_code,
       a.name as account_name, a.account_type, a.subtype, l.debit_minor, l.credit_minor, l.currency,
       l.product_id, l.counterparty_entity_id, l.memo,
       (e.reverses_entry_id is not null
        or exists (select 1 from public.journal_entries r where r.reverses_entry_id = e.id and r.status = 'posted')) as is_voided
  from public.journal_entries e
  join public.journal_lines l on l.entry_id = e.id
  join public.accounts a on a.id = l.account_id
 where e.status = 'posted';

create or replace function public.account_activity(p_entity uuid, p_from date, p_to date)
returns table (
  account_id uuid, code text, name text, account_type public.account_type, subtype text,
  opening_minor text, debit_minor text, credit_minor text, closing_minor text
)
language sql stable
security invoker
set search_path = ''
as $$
  select a.id, a.code, a.name, a.account_type, a.subtype,
         coalesce(sum(x.debit_minor - x.credit_minor) filter (where x.entry_date < p_from), 0)::text,
         coalesce(sum(x.debit_minor) filter (where x.entry_date between p_from and p_to), 0)::text,
         coalesce(sum(x.credit_minor) filter (where x.entry_date between p_from and p_to), 0)::text,
         coalesce(sum(x.debit_minor - x.credit_minor) filter (where x.entry_date <= p_to), 0)::text
    from public.accounts a
    left join (
      select l.account_id, l.debit_minor, l.credit_minor, e.entry_date
        from public.journal_lines l
        join public.journal_entries e on e.id = l.entry_id and e.status = 'posted'
       where l.entity_id = p_entity
         -- Leave out changed/removed entries and the reversals that cancel them.
         and e.reverses_entry_id is null
         and not exists (select 1 from public.journal_entries r where r.reverses_entry_id = e.id and r.status = 'posted')
    ) x on x.account_id = a.id
   where a.entity_id = p_entity
   group by a.id, a.code, a.name, a.account_type, a.subtype
   order by a.code
$$;

alter table public.shared_bills add column if not exists needs_bill boolean not null default true;
update public.shared_bills set needs_bill = false where category_code = '7400';

-- No "attach the bill" reminders for items without a bill, or for replaced payments.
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
     where s.voided_at is null and s.replaced_by is null and b.needs_bill and not s.has_bill and s.paid_on < current_date - 2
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
