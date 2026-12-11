-- Shared bills and utilities (Patrick 2026-12-11): phone, internet, AI tools,
-- electricity / heating and air, water and trash, office rent and the like,
-- shared by several businesses. A shared bill remembers who shares it and how
-- (equal or by percentage), how often it comes and what it usually costs.
-- Paying it posts one split expense (record_split_expense), each business's
-- share in its own utilities category, and moves the next due date along.

insert into public.account_subtypes (code, account_type, name, is_transfer_account) values
  ('utilities', 'expense', 'Utilities', false),
  ('rent', 'expense', 'Rent', false)
on conflict (code) do nothing;

insert into public.chart_template_accounts (template_code, code, name, subtype) values
  ('small_business', '7400', 'Rent: office or workspace', 'rent'),
  ('small_business', '7410', 'Utilities: phone', 'utilities'),
  ('small_business', '7420', 'Utilities: internet', 'utilities'),
  ('small_business', '7430', 'Utilities: AI tools and services', 'utilities'),
  ('small_business', '7440', 'Utilities: electricity, heating and air', 'utilities'),
  ('small_business', '7450', 'Utilities: water, sewer and trash', 'utilities'),
  ('small_business', '7490', 'Utilities: other', 'utilities')
on conflict (template_code, code) do nothing;

-- Existing businesses get the new categories too.
insert into public.accounts (entity_id, code, name, account_type, subtype, currency)
select e.id, t.code, t.name, 'expense', t.subtype, e.base_currency
  from public.legal_entities e
  cross join public.chart_template_accounts t
 where t.template_code = 'small_business' and t.code between '7400' and '7499'
   and not exists (select 1 from public.accounts a where a.entity_id = e.id and a.code = t.code);

create table public.shared_bills (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  vendor text,
  category_code text not null,  -- the same code exists in every business's chart (e.g. 7420)
  typical_amount_minor bigint check (typical_amount_minor is null or typical_amount_minor > 0),
  billing_frequency text not null default 'monthly' check (billing_frequency in ('weekly', 'monthly', 'quarterly', 'annual', 'other')),
  next_due_date date,
  paying_financial_account_id uuid references public.financial_accounts (id),
  split_method text not null default 'equal' check (split_method in ('equal', 'percent')),
  status text not null default 'active' check (status in ('active', 'paused', 'ended')),
  notes text,
  created_by uuid default auth.uid() references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger shared_bills_touch before update on public.shared_bills
  for each row execute function private.touch_updated_at();

create table public.shared_bill_members (
  bill_id uuid not null references public.shared_bills (id) on delete cascade,
  entity_id uuid not null references public.legal_entities (id),
  -- Equal split: every weight is 1. Percent split: the percentage (weights need not total exactly 100).
  weight numeric(9, 4) not null default 1 check (weight > 0),
  primary key (bill_id, entity_id)
);

create table public.shared_bill_payments (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.shared_bills (id),
  paid_on date not null,
  amount_minor bigint not null check (amount_minor > 0),
  source_transaction_id uuid not null unique references public.source_transactions (id),
  voided_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index shared_bill_payments_bill_idx on public.shared_bill_payments (bill_id, paid_on desc);

-- Who can see and manage a shared bill: its creator, or anyone who is an
-- accountant for every business that shares it.
create or replace function public.can_manage_shared_bill(p_bill uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.shared_bills b
     where b.id = p_bill
       and ((b.created_by = auth.uid() and private.is_mfa_session())
            or (exists (select 1 from public.shared_bill_members m where m.bill_id = b.id)
                and not exists (select 1 from public.shared_bill_members m where m.bill_id = b.id
                                  and not public.has_entity_role(m.entity_id, 'accountant'))))
  )
$$;
create or replace function public.can_see_shared_bill(p_bill uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.can_manage_shared_bill(p_bill)
      or exists (select 1 from public.shared_bill_members m where m.bill_id = p_bill
                   and public.has_entity_role(m.entity_id, 'viewer'))
$$;
revoke all on function public.can_manage_shared_bill(uuid), public.can_see_shared_bill(uuid) from public, anon;
grant execute on function public.can_manage_shared_bill(uuid), public.can_see_shared_bill(uuid) to authenticated;

alter table public.shared_bills enable row level security;
alter table public.shared_bill_members enable row level security;
alter table public.shared_bill_payments enable row level security;
revoke all on public.shared_bills, public.shared_bill_members, public.shared_bill_payments from anon;

create policy shared_bills_read on public.shared_bills for select to authenticated
  using ((created_by = auth.uid() and private.is_mfa_session()) or public.can_see_shared_bill(id));
create policy shared_bills_insert on public.shared_bills for insert to authenticated
  with check (created_by = auth.uid() and private.is_mfa_session());
create policy shared_bills_update on public.shared_bills for update to authenticated
  using (public.can_manage_shared_bill(id)) with check (public.can_manage_shared_bill(id));
revoke delete on public.shared_bills from authenticated; -- end it instead; payments keep their history

create policy sbm_read on public.shared_bill_members for select to authenticated
  using (public.can_see_shared_bill(bill_id));
create policy sbm_insert on public.shared_bill_members for insert to authenticated
  with check (public.has_entity_role(entity_id, 'accountant')
              and exists (select 1 from public.shared_bills b where b.id = bill_id
                            and ((b.created_by = auth.uid() and private.is_mfa_session()) or public.can_manage_shared_bill(b.id))));
create policy sbm_update on public.shared_bill_members for update to authenticated
  using (public.can_manage_shared_bill(bill_id)) with check (public.has_entity_role(entity_id, 'accountant'));
create policy sbm_delete on public.shared_bill_members for delete to authenticated
  using (public.can_manage_shared_bill(bill_id));

create policy sbp_read on public.shared_bill_payments for select to authenticated
  using (public.can_see_shared_bill(bill_id));
revoke insert, update, delete on public.shared_bill_payments from authenticated; -- through the functions below

create trigger audit_shared_bills after insert or update or delete on public.shared_bills
  for each row execute function private.write_audit();
create trigger audit_shared_bill_members after insert or update or delete on public.shared_bill_members
  for each row execute function private.write_audit('entity_id');
create trigger audit_shared_bill_payments after insert or update or delete on public.shared_bill_payments
  for each row execute function private.write_audit();

create or replace function private.next_due(p_date date, p_frequency text)
returns date language sql immutable set search_path = '' as $$
  select case p_frequency
    when 'weekly' then p_date + 7
    when 'monthly' then (p_date + interval '1 month')::date
    when 'quarterly' then (p_date + interval '3 months')::date
    when 'annual' then (p_date + interval '1 year')::date
    else null end
$$;

-- Records one payment of a shared bill: splits the amount by the bill's
-- weights (largest remainder, so the cents add up exactly), posts each
-- business's share in the bill's category, and moves the next due date on.
-- Runs as the caller, so every ledger rule and permission check still applies.
create or replace function public.pay_shared_bill(
  p_bill uuid, p_date date, p_amount_minor bigint, p_account uuid default null, p_owner_treatment text default null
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

  memo := b.name;
  if n = 1 then
    details := array[public.record_manual_expense(acct, p_date, p_amount_minor, memo, (lines -> 0 ->> 'entity')::uuid,
                 (lines -> 0 ->> 'expense_account')::uuid, null, b.vendor, p_owner_treatment, null, null, true)];
  else
    details := public.record_split_expense(acct, p_date, memo, lines, b.vendor, p_owner_treatment);
  end if;
  select source_transaction_id into txn from public.expense_details where id = details[1];

  insert into public.shared_bill_payments (bill_id, paid_on, amount_minor, source_transaction_id)
  values (b.id, p_date, p_amount_minor, txn)
  returning id into payment;

  update public.shared_bills
     set next_due_date = case when next_due_date is null then next_due_date
                              else coalesce(private.next_due(greatest(next_due_date, p_date - 10), billing_frequency), next_due_date) end,
         paying_financial_account_id = coalesce(paying_financial_account_id, acct)
   where id = b.id;
  return payment;
end $$;
revoke all on function public.pay_shared_bill(uuid, date, bigint, uuid, text) from public, anon;
grant execute on function public.pay_shared_bill(uuid, date, bigint, uuid, text) to authenticated;

-- Payments are inserted by pay_shared_bill (running as the caller); allow only that path.
create policy sbp_insert on public.shared_bill_payments for insert to authenticated
  with check (public.can_manage_shared_bill(bill_id));
grant insert on public.shared_bill_payments to authenticated;


-- Removes a payment: voids every business's share with reversing entries.
create or replace function public.void_shared_bill_payment(p_payment uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  p public.shared_bill_payments;
  d uuid;
begin
  select * into p from public.shared_bill_payments where id = p_payment and voided_at is null;
  if p.id is null or not public.can_manage_shared_bill(p.bill_id) then
    raise exception 'Payment not found or not accessible' using errcode = 'no_data_found';
  end if;
  select id into d from public.expense_details where source_transaction_id = p.source_transaction_id and status = 'posted' limit 1;
  if d is not null then
    perform public.void_expense(d, 'Shared bill payment removed');
  end if;
  update public.shared_bill_payments set voided_at = now() where id = p.id;
  -- Keep the removed payment out of the review queue (as removed trips are).
  update public.source_transactions set review_status = 'ignored' where id = p.source_transaction_id;
end $$;

revoke all on function public.void_shared_bill_payment(uuid) from public, anon;
grant execute on function public.void_shared_bill_payment(uuid) to authenticated;

-- Each business's share of each shared bill, by its weight (for per-business views).
create view public.shared_bill_shares with (security_invoker = true) as
select b.id as bill_id, b.name, b.vendor, b.category_code, b.billing_frequency, b.next_due_date, b.status,
       b.typical_amount_minor, m.entity_id, m.weight,
       (m.weight / sum(m.weight) over (partition by b.id))::numeric(9, 6) as fraction,
       (select count(*) from public.shared_bill_members x where x.bill_id = b.id)::int as member_count
  from public.shared_bills b
  join public.shared_bill_members m on m.bill_id = b.id;
revoke all on public.shared_bill_shares from anon;
grant select on public.shared_bill_shares to authenticated;

-- Notifications: a shared bill due within a week.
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
           '/shared-bills', b.next_due_date,
           'shared_bill:' || b.id || ':' || b.next_due_date
      from public.shared_bills b
     where b.status = 'active' and b.next_due_date <= current_date + 7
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
