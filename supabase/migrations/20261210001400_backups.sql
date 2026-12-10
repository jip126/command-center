-- M7: backups. A scheduled GitHub Actions job dumps the database and document
-- files, encrypts them to the owner's age public key and stores them in a
-- private repository. The private key never leaves the owner's hands.

-- The owner's age public key (recipient). Not secret; one row.
create table public.backup_settings (
  id boolean primary key default true check (id),
  age_recipient text not null check (age_recipient ~ '^age1[02-9ac-hj-np-z]{58}$'),
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now()
);

-- Written by the backup job (as the database owner), read in the app.
create table public.backup_runs (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null,
  finished_at timestamptz not null default now(),
  status text not null check (status in ('ok', 'failed')),
  file_name text,
  size_bytes bigint,
  sha256 text,
  row_counts jsonb,
  storage_files int,
  restore_test text check (restore_test in ('passed', 'failed', 'skipped')),
  message text,
  run_url text
);
create index backup_runs_finished_idx on public.backup_runs (finished_at desc);

alter table public.backup_settings enable row level security;
alter table public.backup_runs enable row level security;
create policy backup_settings_read on public.backup_settings for select to authenticated using (public.is_portfolio_owner());
create policy backup_settings_insert on public.backup_settings for insert to authenticated with check (public.is_portfolio_owner());
create policy backup_settings_update on public.backup_settings for update to authenticated
  using (public.is_portfolio_owner()) with check (public.is_portfolio_owner());
revoke delete on public.backup_settings from authenticated;
create policy backup_runs_read on public.backup_runs for select to authenticated using (public.is_portfolio_owner());
revoke insert, update, delete on public.backup_runs from authenticated;

create or replace function private.backup_settings_touch()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;
create trigger backup_settings_touch before insert or update on public.backup_settings
  for each row execute function private.backup_settings_touch();

-- Row counts the backup job records and the restore test compares.
create or replace function public.backup_row_counts()
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  t text;
  n bigint;
  out jsonb := '{}';
begin
  foreach t in array array['legal_entities', 'accounts', 'journal_entries', 'journal_lines', 'financial_accounts',
                           'source_transactions', 'expense_details', 'documents', 'document_versions', 'tasks',
                           'subscriptions', 'products', 'audit_log'] loop
    execute format('select count(*) from public.%I', t) into n;
    out := out || jsonb_build_object(t, n);
  end loop;
  return out;
end $$;
revoke all on function public.backup_row_counts() from public, anon, authenticated;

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

