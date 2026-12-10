-- M5: documents (private storage, immutable versions), readiness checklist and
-- tasks, and in-app notifications.

-- ---------------------------------------------------------------------------
-- Documents
-- ---------------------------------------------------------------------------
-- Private bucket, 50 MB per file (the Supabase Free maximum).
insert into storage.buckets (id, name, public, file_size_limit)
values ('documents', 'documents', false, 52428800)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

create table public.documents (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id) on delete restrict,
  title text not null check (length(trim(title)) > 0),
  category text not null default 'other' check (category in (
    'formation', 'operating_agreement', 'tax', 'registration', 'license', 'insurance', 'contract',
    'bank', 'receipt', 'invoice', 'legal', 'other'
  )),
  -- Sensitive documents (tax returns, EIN letters, bank statements) are visible to accountant and above.
  sensitive boolean not null default false,
  document_date date,
  expires_on date,
  notes text,
  archived_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (entity_id, id)
);
create index documents_entity_idx on public.documents (entity_id);
create trigger documents_touch before update on public.documents
  for each row execute function private.touch_updated_at();

-- Each upload is a new version; versions are never changed or deleted.
create table public.document_versions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null,
  entity_id uuid not null,
  version_no int not null check (version_no > 0),
  storage_path text not null unique,
  file_name text not null,
  mime_type text,
  size_bytes bigint not null check (size_bytes >= 0 and size_bytes <= 52428800),
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by uuid default auth.uid(),
  uploaded_at timestamptz not null default now(),
  foreign key (entity_id, document_id) references public.documents (entity_id, id) on delete restrict,
  unique (document_id, version_no)
);

-- Links from a document to the record it supports (an expense, registration, task...).
create table public.document_links (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null,
  entity_id uuid not null,
  target_kind text not null check (target_kind in (
    'source_transaction', 'expense_detail', 'registration', 'task', 'subscription', 'ownership_interest'
  )),
  target_id uuid not null,
  created_at timestamptz not null default now(),
  foreign key (entity_id, document_id) references public.documents (entity_id, id) on delete cascade,
  unique (document_id, target_kind, target_id)
);
create index document_links_target_idx on public.document_links (target_kind, target_id);

create view public.document_list with (security_invoker = true) as
select d.*, v.id as current_version_id, v.version_no, v.file_name, v.mime_type, v.size_bytes, v.uploaded_at,
       (select count(*) from public.document_versions x where x.document_id = d.id) as version_count
  from public.documents d
  left join lateral (
    select * from public.document_versions dv where dv.document_id = d.id order by dv.version_no desc limit 1
  ) v on true;

create or replace function public.can_read_document(p_document uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.documents d
     where d.id = p_document
       and public.has_entity_role(d.entity_id, case when d.sensitive then 'accountant' else 'viewer' end::public.membership_role)
  )
$$;

create or replace function public.can_write_document(p_document uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.documents d
     where d.id = p_document and d.archived_at is null
       and public.has_entity_role(d.entity_id, case when d.sensitive then 'accountant' else 'employee' end::public.membership_role)
  )
$$;

-- Storage paths are "<entity_id>/<document_id>/<version uuid>/<file name>".
create or replace function public.document_id_from_path(p_name text)
returns uuid
language sql immutable
set search_path = ''
as $$
  select case when p_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}/[^/]+$'
              then split_part(p_name, '/', 2)::uuid end
$$;

create or replace function private.document_path_matches(p_name text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.documents d
     where d.id = public.document_id_from_path(p_name)
       and d.entity_id::text = split_part(p_name, '/', 1)
  )
$$;

create policy documents_objects_read on storage.objects for select to authenticated
  using (bucket_id = 'documents' and public.can_read_document(public.document_id_from_path(name)));
create policy documents_objects_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'documents' and private.document_path_matches(name)
              and public.can_write_document(public.document_id_from_path(name)));
-- No update or delete policies: stored files are immutable from the app.

-- Creates the document record. The file is uploaded next, then add_document_version records it.
create or replace function public.create_document(
  p_entity uuid, p_title text, p_category text default 'other', p_sensitive boolean default false,
  p_document_date date default null, p_expires_on date default null, p_notes text default null
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  new_id uuid;
begin
  if not public.has_entity_role(p_entity, case when p_sensitive then 'accountant' else 'employee' end::public.membership_role) then
    raise exception 'You cannot add documents to this business' using errcode = 'insufficient_privilege';
  end if;
  insert into public.documents (entity_id, title, category, sensitive, document_date, expires_on, notes, created_by)
  values (p_entity, trim(p_title), p_category, p_sensitive, p_document_date, p_expires_on, p_notes, auth.uid())
  returning id into new_id;
  return new_id;
end
$$;

create or replace function public.add_document_version(
  p_document uuid, p_storage_path text, p_file_name text, p_mime_type text, p_size_bytes bigint, p_sha256 text
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  doc public.documents;
  next_no int;
  new_id uuid;
begin
  select * into doc from public.documents where id = p_document for update;
  if doc.id is null or not public.can_write_document(p_document) then
    raise exception 'You cannot add files to this document' using errcode = 'insufficient_privilege';
  end if;
  if public.document_id_from_path(p_storage_path) is distinct from p_document
     or split_part(p_storage_path, '/', 1) <> doc.entity_id::text then
    raise exception 'File path does not belong to this document';
  end if;
  select coalesce(max(version_no), 0) + 1 into next_no from public.document_versions where document_id = p_document;
  insert into public.document_versions (document_id, entity_id, version_no, storage_path, file_name, mime_type, size_bytes, sha256, uploaded_by)
  values (p_document, doc.entity_id, next_no, p_storage_path, p_file_name, p_mime_type, p_size_bytes, lower(p_sha256), auth.uid())
  returning id into new_id;
  update public.documents set updated_at = now() where id = p_document;
  return new_id;
end
$$;

-- ---------------------------------------------------------------------------
-- Readiness checklist and tasks
-- ---------------------------------------------------------------------------
create table public.readiness_templates (
  code text primary key,
  title text not null,
  category text not null check (category in ('banking', 'legal', 'tax', 'compliance', 'operations', 'credit')),
  description text,
  sort_order int not null default 0,
  only_when_formed boolean not null default false
);

insert into public.readiness_templates (code, title, category, description, sort_order, only_when_formed) values
  ('ein', 'Get an EIN', 'tax', 'Federal employer identification number from the IRS.', 10, true),
  ('operating_agreement', 'Sign an operating agreement', 'legal', 'Keep the signed copy in Documents.', 20, true),
  ('registered_agent', 'Set up a registered agent', 'legal', null, 30, true),
  ('business_bank_account', 'Open a business bank account', 'banking', 'Keeps business and personal money separate.', 40, true),
  ('business_credit_card', 'Get a business credit card', 'banking', null, 50, true),
  ('duns', 'Get a DUNS number', 'credit', 'Free from Dun & Bradstreet. Often needed for app stores and grants.', 60, true),
  ('state_tax_registration', 'Register for state taxes, if required', 'tax', 'Sales tax or other state accounts where you have obligations.', 70, true),
  ('annual_report', 'Calendar the annual report', 'compliance', 'Add it under Registrations so the due date is tracked.', 80, true),
  ('licenses_permits', 'Get any business licenses or permits', 'compliance', 'City, county or state, depending on the business.', 90, true),
  ('insurance', 'Decide on business insurance', 'operations', null, 100, true),
  ('payment_processor', 'Set up a payment processor', 'operations', 'For example Stripe or Square, when you start taking payments.', 110, true),
  ('developer_accounts', 'Set up developer or store accounts', 'operations', 'App stores, game platforms or marketplaces this business sells through.', 120, true),
  ('domain_website', 'Register a domain and website', 'operations', null, 130, false),
  ('bookkeeping', 'Record expenses in the command center', 'operations', 'Add the business accounts and import or enter expenses.', 140, false);

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id) on delete restrict,
  template_code text references public.readiness_templates (code),
  title text not null check (length(trim(title)) > 0),
  description text,
  category text not null default 'operations',
  is_readiness boolean not null default false,
  status text not null default 'not_started' check (status in ('not_started', 'in_progress', 'blocked', 'done', 'not_applicable')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high')),
  blocked_reason text,
  due_date date,
  completed_at timestamptz,
  completed_automatically boolean not null default false,
  sort_order int not null default 0,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'blocked' or blocked_reason is not null)
);
create unique index tasks_template_idx on public.tasks (entity_id, template_code) where template_code is not null;
create index tasks_entity_idx on public.tasks (entity_id, status);
create trigger tasks_touch before update on public.tasks
  for each row execute function private.touch_updated_at();

create or replace function private.task_completion()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'done' and (tg_op = 'INSERT' or old.status <> 'done') then
    new.completed_at := coalesce(new.completed_at, now());
  elsif new.status <> 'done' then
    new.completed_at := null;
    new.completed_automatically := false;
  end if;
  return new;
end
$$;
create trigger tasks_completion before insert or update on public.tasks
  for each row execute function private.task_completion();

create or replace function private.seed_readiness(p_entity uuid)
returns void
language sql security definer
set search_path = ''
as $$
  insert into public.tasks (entity_id, template_code, title, description, category, is_readiness, sort_order, created_by)
  select p_entity, t.code, t.title, t.description, t.category, true, t.sort_order, null
    from public.readiness_templates t
   where not exists (select 1 from public.tasks x where x.entity_id = p_entity and x.template_code = t.code)
$$;

create or replace function private.seed_readiness_trigger()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform private.seed_readiness(new.id);
  return new;
end
$$;
create trigger legal_entities_seed_readiness after insert on public.legal_entities
  for each row execute function private.seed_readiness_trigger();

-- Marks a checklist item done when the app sees the evidence (an account, an identifier...).
create or replace function private.complete_readiness(p_entity uuid, p_code text)
returns void
language sql security definer
set search_path = ''
as $$
  update public.tasks set status = 'done', completed_automatically = true, blocked_reason = null
   where entity_id = p_entity and template_code = p_code and status in ('not_started', 'in_progress', 'blocked')
$$;

create or replace function private.readiness_from_account()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.entity_id is not null and new.is_active then
    if new.account_type in ('checking', 'savings') then
      perform private.complete_readiness(new.entity_id, 'business_bank_account');
    elsif new.account_type = 'credit_card' then
      perform private.complete_readiness(new.entity_id, 'business_credit_card');
    elsif new.account_type = 'payment_processor' then
      perform private.complete_readiness(new.entity_id, 'payment_processor');
    end if;
  end if;
  return new;
end
$$;
create trigger financial_accounts_readiness after insert on public.financial_accounts
  for each row execute function private.readiness_from_account();

create or replace function private.readiness_from_identifier()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.kind in ('ein', 'duns') then
    perform private.complete_readiness(new.entity_id, new.kind);
  end if;
  return new;
end
$$;
create trigger entity_identifiers_readiness after insert on public.entity_identifiers
  for each row execute function private.readiness_from_identifier();

create or replace function private.readiness_from_document()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.version_no = 1 and exists (select 1 from public.documents d where d.id = new.document_id and d.category = 'operating_agreement') then
    perform private.complete_readiness(new.entity_id, 'operating_agreement');
  end if;
  return new;
end
$$;
create trigger document_versions_readiness after insert on public.document_versions
  for each row execute function private.readiness_from_document();

-- Existing businesses get the checklist, with items already evidenced marked done.
select private.seed_readiness(id) from public.legal_entities;
select private.complete_readiness(entity_id, case when account_type = 'credit_card' then 'business_credit_card'
                                                  when account_type = 'payment_processor' then 'payment_processor'
                                                  else 'business_bank_account' end)
  from public.financial_accounts
 where entity_id is not null and is_active and account_type in ('checking', 'savings', 'credit_card', 'payment_processor');
select private.complete_readiness(entity_id, kind) from public.entity_identifiers where kind in ('ein', 'duns');

-- Items that only apply once formed are shown as "not applicable yet" by the app for unformed businesses.
create view public.readiness_summary with (security_invoker = true) as
select t.entity_id,
       count(*) filter (where t.status <> 'not_applicable') as total,
       count(*) filter (where t.status = 'done') as done,
       count(*) filter (where t.status = 'blocked') as blocked
  from public.tasks t
 where t.is_readiness
 group by t.entity_id;

-- ---------------------------------------------------------------------------
-- Notifications (generated on demand; no scheduled jobs needed)
-- ---------------------------------------------------------------------------
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  entity_id uuid references public.legal_entities (id) on delete cascade,
  kind text not null,
  title text not null,
  link text,
  due_date date,
  dedupe_key text not null,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, dedupe_key)
);
create index notifications_user_idx on public.notifications (user_id, read_at);

-- Adds notifications for things coming due that the caller can see. Safe to call often.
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
  )
  insert into public.notifications (user_id, entity_id, kind, title, link, due_date, dedupe_key)
  select auth.uid(), c.entity_id, c.kind, c.title, c.link, c.due_date, c.dedupe_key from candidates c
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics added = row_count;
  return added;
end
$$;

-- ---------------------------------------------------------------------------
-- Row level security, grants and audit
-- ---------------------------------------------------------------------------
alter table public.documents enable row level security;
alter table public.document_versions enable row level security;
alter table public.document_links enable row level security;
alter table public.readiness_templates enable row level security;
alter table public.tasks enable row level security;
alter table public.notifications enable row level security;

create policy documents_read on public.documents for select to authenticated
  using (public.has_entity_role(entity_id, case when sensitive then 'accountant' else 'viewer' end::public.membership_role));
create policy documents_update on public.documents for update to authenticated
  using (public.has_entity_role(entity_id, case when sensitive then 'accountant' else 'employee' end::public.membership_role))
  with check (public.has_entity_role(entity_id, case when sensitive then 'accountant' else 'employee' end::public.membership_role));
revoke insert, delete on public.documents from authenticated;
-- Moving a document to another business is not allowed (its files live under that business).
revoke update on public.documents from authenticated;
grant update (title, category, sensitive, document_date, expires_on, notes, archived_at) on public.documents to authenticated;

create policy document_versions_read on public.document_versions for select to authenticated
  using (public.can_read_document(document_id));
revoke insert, update, delete on public.document_versions from authenticated;

create policy document_links_read on public.document_links for select to authenticated
  using (public.can_read_document(document_id));
create policy document_links_insert on public.document_links for insert to authenticated
  with check (public.can_write_document(document_id));
create policy document_links_delete on public.document_links for delete to authenticated
  using (public.can_write_document(document_id));
revoke update on public.document_links from authenticated;

create policy readiness_templates_read on public.readiness_templates for select to authenticated
  using (private.is_mfa_session());
revoke insert, update, delete on public.readiness_templates from authenticated;

create policy tasks_read on public.tasks for select to authenticated
  using (public.has_entity_role(entity_id, 'viewer'));
create policy tasks_insert on public.tasks for insert to authenticated
  with check (public.has_entity_role(entity_id, 'employee') and template_code is null and not is_readiness);
create policy tasks_update on public.tasks for update to authenticated
  using (public.has_entity_role(entity_id, 'employee'))
  with check (public.has_entity_role(entity_id, 'employee'));
create policy tasks_delete on public.tasks for delete to authenticated
  using (public.has_entity_role(entity_id, 'partner') and template_code is null);
revoke update on public.tasks from authenticated;
grant update (title, description, status, priority, blocked_reason, due_date, sort_order, category) on public.tasks to authenticated;

create policy notifications_read on public.notifications for select to authenticated
  using (user_id = auth.uid() and private.is_mfa_session());
create policy notifications_update on public.notifications for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy notifications_insert on public.notifications for insert to authenticated
  with check (user_id = auth.uid() and private.is_mfa_session()
              and (entity_id is null or public.has_entity_role(entity_id, 'viewer')));
revoke update, delete on public.notifications from authenticated;
grant update (read_at) on public.notifications to authenticated;

revoke all on function public.create_document(uuid, text, text, boolean, date, date, text) from public, anon;
revoke all on function public.add_document_version(uuid, text, text, text, bigint, text) from public, anon;
revoke all on function public.refresh_notifications() from public, anon;
revoke all on function public.can_read_document(uuid) from public, anon;
revoke all on function public.can_write_document(uuid) from public, anon;
grant execute on function public.create_document(uuid, text, text, boolean, date, date, text) to authenticated;
grant execute on function public.add_document_version(uuid, text, text, text, bigint, text) to authenticated;
grant execute on function public.refresh_notifications() to authenticated;
grant execute on function public.can_read_document(uuid) to authenticated;
grant execute on function public.can_write_document(uuid) to authenticated;
grant execute on function public.document_id_from_path(text) to authenticated;
grant execute on all functions in schema private to authenticated, service_role;
grant select on public.document_list, public.readiness_summary to authenticated;

create trigger audit_documents after insert or update or delete on public.documents
  for each row execute function private.write_audit('entity_id');
create trigger audit_document_versions after insert or update or delete on public.document_versions
  for each row execute function private.write_audit('entity_id');
create trigger audit_tasks after insert or update or delete on public.tasks
  for each row execute function private.write_audit('entity_id');
