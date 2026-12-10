-- M1: parties, legal entities, ownership, registrations, products,
-- memberships, row level security and the audit log.
--
-- Rules that protect integrity live here, not in the browser.

create extension if not exists btree_gist with schema extensions;

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------
create type public.party_kind as enum ('person', 'entity');

create type public.formation_status as enum (
  'not_formed',   -- idea or planning, no legal entity yet
  'in_formation', -- filing submitted
  'formed',
  'dissolved'
);

create type public.business_stage as enum (
  'idea', 'planning', 'formation', 'development', 'pre_launch', 'launching',
  'revenue_generating', 'established', 'suspended', 'closed'
);

create type public.membership_role as enum ('viewer', 'employee', 'partner', 'accountant', 'owner');

create type public.reporting_basis as enum ('cash', 'accrual');

-- ---------------------------------------------------------------------------
-- Portfolio owners: the only users allowed to create new entities.
-- ---------------------------------------------------------------------------
create table public.portfolio_owners (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Parties: every person or company that can own something.
-- ---------------------------------------------------------------------------
create table public.parties (
  id uuid primary key default gen_random_uuid(),
  kind public.party_kind not null,
  display_name text not null check (length(trim(display_name)) > 0),
  -- For person parties: the app user this person is, if any.
  user_id uuid references auth.users (id),
  notes text,
  created_by uuid references auth.users (id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.entity_types (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  is_system boolean not null default false,
  created_at timestamptz not null default now()
);

insert into public.entity_types (code, name, is_system) values
  ('llc', 'Limited liability company', true),
  ('corporation', 'Corporation', true),
  ('partnership', 'Partnership', true),
  ('sole_proprietorship', 'Sole proprietorship', true),
  ('nonprofit', 'Nonprofit corporation', true),
  ('other', 'Other', true);

-- A legal entity shares its id with its party row, so it can be an owner too.
create table public.legal_entities (
  id uuid primary key references public.parties (id) on delete restrict,
  legal_name text not null check (length(trim(legal_name)) > 0),
  dba text,
  description text,
  industry text,
  naics_code text check (naics_code is null or naics_code ~ '^[0-9]{2,6}$'),
  entity_type_id uuid references public.entity_types (id),
  formation_status public.formation_status not null default 'not_formed',
  stage public.business_stage not null default 'idea',
  formation_date date,
  formation_jurisdiction text,
  fiscal_year_end_month smallint not null default 12 check (fiscal_year_end_month between 1 and 12),
  reporting_basis public.reporting_basis not null default 'cash',
  base_currency char(3) not null default 'USD' check (base_currency ~ '^[A-Z]{3}$'),
  website text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Formation details are only required once an entity is formed.
  constraint formed_entities_have_formation_details check (
    formation_status in ('not_formed', 'in_formation')
    or (entity_type_id is not null and formation_jurisdiction is not null)
  )
);

-- Tax classification is separate from legal entity type and dated.
create table public.entity_tax_profiles (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id) on delete restrict,
  tax_classification text not null, -- e.g. 'disregarded entity', 'partnership', 'C corporation', 'S corporation'
  elections text,
  accounting_method text not null default 'cash',
  effective_from date not null,
  effective_to date,
  notes text,
  created_at timestamptz not null default now(),
  check (effective_to is null or effective_to > effective_from),
  exclude using gist (
    entity_id with =,
    daterange(effective_from, effective_to, '[)') with &&
  )
);

-- EIN and other identifiers in their own rows so they are never exported by accident.
create table public.entity_identifiers (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id) on delete restrict,
  kind text not null check (kind in ('ein', 'duns', 'state_registration', 'state_tax_id', 'other')),
  jurisdiction text,
  value text not null,
  notes text,
  created_at timestamptz not null default now()
);

create table public.addresses (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id) on delete restrict,
  kind text not null check (kind in ('principal', 'mailing', 'registered_office', 'location', 'other')),
  line1 text not null,
  line2 text,
  city text,
  region text,
  postal_code text,
  country char(2) not null default 'US',
  effective_from date not null default current_date,
  effective_to date,
  created_at timestamptz not null default now(),
  check (effective_to is null or effective_to > effective_from)
);

create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id) on delete restrict,
  name text not null,
  role text,
  email text,
  phone text,
  notes text,
  created_at timestamptz not null default now()
);

create table public.registered_agents (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id) on delete restrict,
  jurisdiction text not null,
  name text not null,
  address text,
  effective_from date not null default current_date,
  effective_to date,
  created_at timestamptz not null default now(),
  check (effective_to is null or effective_to > effective_from)
);

-- One row per jurisdiction obligation. A Florida LLC registered in Virginia
-- is one legal entity with two rows here.
create table public.jurisdiction_registrations (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id) on delete restrict,
  jurisdiction text not null,
  kind text not null check (kind in (
    'formation', 'foreign_qualification', 'tax_registration', 'license', 'permit', 'annual_report', 'other'
  )),
  name text,
  registration_number text,
  status text not null default 'unknown' check (status in (
    'unknown', 'not_started', 'in_progress', 'active', 'expired', 'withdrawn', 'not_applicable'
  )),
  registered_on date,
  due_date date,
  renewal_date date,
  fee_minor bigint check (fee_minor is null or fee_minor >= 0),
  fee_currency char(3) not null default 'USD',
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Ownership: a dated link from any party to a legal entity.
create table public.ownership_interests (
  id uuid primary key default gen_random_uuid(),
  owner_party_id uuid not null references public.parties (id) on delete restrict,
  owned_entity_id uuid not null references public.legal_entities (id) on delete restrict,
  economic_pct numeric(9, 6) not null check (economic_pct >= 0 and economic_pct <= 100),
  voting_pct numeric(9, 6) check (voting_pct is null or (voting_pct >= 0 and voting_pct <= 100)),
  interest_class text not null default 'membership',
  effective_from date not null,
  effective_to date,
  supporting_document_id uuid, -- linked to documents in M5
  notes text,
  created_at timestamptz not null default now(),
  check (owner_party_id <> owned_entity_id),
  check (effective_to is null or effective_to > effective_from)
);
create index ownership_interests_owned_idx on public.ownership_interests (owned_entity_id);
create index ownership_interests_owner_idx on public.ownership_interests (owner_party_id);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id) on delete restrict,
  name text not null,
  product_type text not null check (product_type in ('game', 'app', 'website', 'location', 'service', 'other')),
  development_status text not null default 'idea' check (development_status in (
    'idea', 'in_development', 'testing', 'launched', 'paused', 'retired'
  )),
  launch_date date,
  description text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.entity_memberships (
  user_id uuid not null references auth.users (id) on delete cascade,
  entity_id uuid not null references public.legal_entities (id) on delete cascade,
  role public.membership_role not null,
  granted_by uuid references auth.users (id),
  granted_at timestamptz not null default now(),
  primary key (user_id, entity_id)
);

-- ---------------------------------------------------------------------------
-- Authorization helpers
-- ---------------------------------------------------------------------------
create or replace function private.role_rank(r public.membership_role)
returns int language sql immutable as $$
  select case r
    when 'viewer' then 10
    when 'employee' then 20
    when 'partner' then 30
    when 'accountant' then 40
    when 'owner' then 50
  end
$$;

-- All data access requires a session that completed MFA.
create or replace function private.is_mfa_session()
returns boolean language sql stable as $$
  select auth.uid() is not null and coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
$$;

create or replace function public.has_entity_role(target_entity uuid, min_role public.membership_role)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select private.is_mfa_session() and exists (
    select 1 from public.entity_memberships m
    where m.entity_id = target_entity
      and m.user_id = auth.uid()
      and private.role_rank(m.role) >= private.role_rank(min_role)
  )
$$;

create or replace function public.is_portfolio_owner()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select private.is_mfa_session()
     and exists (select 1 from public.portfolio_owners p where p.user_id = auth.uid())
$$;

-- A party is visible if it is an entity you can see, the person record of
-- yourself, a party you created, or an owner of an entity you can see.
create or replace function public.can_see_party(target_party uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select private.is_mfa_session() and (
    public.has_entity_role(target_party, 'viewer')
    or exists (select 1 from public.parties p
               where p.id = target_party and (p.user_id = auth.uid() or p.created_by = auth.uid()))
    or exists (select 1 from public.ownership_interests o
               where o.owner_party_id = target_party
                 and public.has_entity_role(o.owned_entity_id, 'viewer'))
  )
$$;

revoke all on function public.has_entity_role(uuid, public.membership_role) from public, anon;
revoke all on function public.is_portfolio_owner() from public, anon;
revoke all on function public.can_see_party(uuid) from public, anon;
grant execute on function public.has_entity_role(uuid, public.membership_role) to authenticated, service_role;
grant execute on function public.is_portfolio_owner() to authenticated, service_role;
grant execute on function public.can_see_party(uuid) to authenticated, service_role;
grant execute on all functions in schema private to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Ownership cycle prevention
-- ---------------------------------------------------------------------------
create or replace function private.prevent_ownership_cycle()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  cycle_found boolean;
begin
  -- Serialize ownership changes so two concurrent inserts cannot form a cycle.
  perform pg_advisory_xact_lock(hashtext('ownership_interests'));

  -- Would the owner become owned (directly or indirectly) by the entity it owns?
  -- Walk upward from the owner through every row whose dates overlap the new row.
  with recursive owners_up(party_id, path) as (
    select o.owner_party_id, array[o.owned_entity_id]
    from public.ownership_interests o
    where o.owned_entity_id = new.owner_party_id
      and o.id <> new.id
      and daterange(o.effective_from, o.effective_to, '[)')
          && daterange(new.effective_from, new.effective_to, '[)')
    union all
    select o.owner_party_id, u.path || o.owned_entity_id
    from public.ownership_interests o
    join owners_up u on o.owned_entity_id = u.party_id
    where o.id <> new.id
      and not (o.owned_entity_id = any (u.path))
      and daterange(o.effective_from, o.effective_to, '[)')
          && daterange(new.effective_from, new.effective_to, '[)')
  )
  select exists (select 1 from owners_up where party_id = new.owned_entity_id) into cycle_found;

  if cycle_found then
    raise exception 'Ownership cycle: % cannot own % because it is already owned by it through another entity',
      new.owner_party_id, new.owned_entity_id
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;

create trigger ownership_interests_no_cycle
  before insert or update on public.ownership_interests
  for each row execute function private.prevent_ownership_cycle();

-- Ownership rows are history: only the end date and notes may change.
create or replace function private.ownership_history_is_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.owner_party_id is distinct from old.owner_party_id
     or new.owned_entity_id is distinct from old.owned_entity_id
     or new.economic_pct is distinct from old.economic_pct
     or new.voting_pct is distinct from old.voting_pct
     or new.interest_class is distinct from old.interest_class
     or new.effective_from is distinct from old.effective_from
     or (old.effective_to is not null and new.effective_to is distinct from old.effective_to) then
    raise exception 'Ownership history cannot be rewritten. Close this interest with an end date and record a new one.'
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;

create trigger ownership_interests_append_only
  before update on public.ownership_interests
  for each row execute function private.ownership_history_is_append_only();

-- Ownership as of a date, for the ownership screen and exports.
create or replace function public.ownership_as_of(target_entity uuid, as_of date)
returns setof public.ownership_interests
language sql stable
set search_path = ''
as $$
  select * from public.ownership_interests o
  where o.owned_entity_id = target_entity
    and o.effective_from <= as_of
    and (o.effective_to is null or o.effective_to > as_of)
$$;

-- ---------------------------------------------------------------------------
-- updated_at maintenance
-- ---------------------------------------------------------------------------
create or replace function private.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end
$$;

create trigger parties_touch before update on public.parties
  for each row execute function private.touch_updated_at();
create trigger legal_entities_touch before update on public.legal_entities
  for each row execute function private.touch_updated_at();
create trigger registrations_touch before update on public.jurisdiction_registrations
  for each row execute function private.touch_updated_at();
create trigger products_touch before update on public.products
  for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Audit log: append-only record of every change.
-- ---------------------------------------------------------------------------
create table public.audit_log (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  actor_user_id uuid,
  table_name text not null,
  row_id text,
  entity_id uuid,
  action text not null check (action in ('INSERT', 'UPDATE', 'DELETE', 'EVENT')),
  old_data jsonb,
  new_data jsonb,
  note text
);
create index audit_log_entity_idx on public.audit_log (entity_id, occurred_at desc);

-- Fields that must never be copied into the audit log in clear text.
create or replace function private.redact(data jsonb)
returns jsonb language sql immutable as $$
  select case when data is null then null else (
    select coalesce(jsonb_object_agg(
      key,
      case when key ~* '(token|secret|password|api_key|access_key)' then to_jsonb('[redacted]'::text) else value end
    ), '{}'::jsonb)
    from jsonb_each(data)
  ) end
$$;

create or replace function private.write_audit()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  old_j jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  new_j jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  any_j jsonb := coalesce(new_j, old_j);
  ent uuid;
begin
  -- Each audited table names the column that holds its entity in TG_ARGV[0].
  if tg_nargs > 0 then
    ent := nullif(any_j ->> tg_argv[0], '')::uuid;
  end if;
  insert into public.audit_log (actor_user_id, table_name, row_id, entity_id, action, old_data, new_data)
  values (auth.uid(), tg_table_name, coalesce(any_j ->> 'id', any_j ->> 'user_id'), ent, tg_op,
          private.redact(old_j), private.redact(new_j));
  return null;
end
$$;

create trigger audit_parties after insert or update or delete on public.parties
  for each row execute function private.write_audit('id');
create trigger audit_legal_entities after insert or update or delete on public.legal_entities
  for each row execute function private.write_audit('id');
create trigger audit_entity_tax_profiles after insert or update or delete on public.entity_tax_profiles
  for each row execute function private.write_audit('entity_id');
create trigger audit_entity_identifiers after insert or update or delete on public.entity_identifiers
  for each row execute function private.write_audit('entity_id');
create trigger audit_addresses after insert or update or delete on public.addresses
  for each row execute function private.write_audit('entity_id');
create trigger audit_contacts after insert or update or delete on public.contacts
  for each row execute function private.write_audit('entity_id');
create trigger audit_registered_agents after insert or update or delete on public.registered_agents
  for each row execute function private.write_audit('entity_id');
create trigger audit_registrations after insert or update or delete on public.jurisdiction_registrations
  for each row execute function private.write_audit('entity_id');
create trigger audit_ownership after insert or update or delete on public.ownership_interests
  for each row execute function private.write_audit('owned_entity_id');
create trigger audit_products after insert or update or delete on public.products
  for each row execute function private.write_audit('entity_id');
create trigger audit_memberships after insert or update or delete on public.entity_memberships
  for each row execute function private.write_audit('entity_id');

-- ---------------------------------------------------------------------------
-- Creating an entity: creates the party, the entity and the creator's owner
-- membership in one step. Only portfolio owners may do this.
-- ---------------------------------------------------------------------------
create or replace function public.create_legal_entity(
  p_legal_name text,
  p_stage public.business_stage default 'idea',
  p_formation_status public.formation_status default 'not_formed',
  p_entity_type_code text default null,
  p_formation_jurisdiction text default null,
  p_formation_date date default null
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  new_id uuid;
  type_id uuid;
begin
  if not public.is_portfolio_owner() then
    raise exception 'Only a portfolio owner with an MFA session can create entities'
      using errcode = 'insufficient_privilege';
  end if;

  if p_entity_type_code is not null then
    select id into type_id from public.entity_types where code = p_entity_type_code;
    if type_id is null then
      raise exception 'Unknown entity type %', p_entity_type_code;
    end if;
  end if;

  insert into public.parties (kind, display_name, created_by)
  values ('entity', p_legal_name, auth.uid())
  returning id into new_id;

  insert into public.legal_entities (id, legal_name, stage, formation_status, entity_type_id,
                                     formation_jurisdiction, formation_date)
  values (new_id, p_legal_name, p_stage, p_formation_status, type_id,
          p_formation_jurisdiction, p_formation_date);

  insert into public.entity_memberships (user_id, entity_id, role, granted_by)
  values (auth.uid(), new_id, 'owner', auth.uid());

  return new_id;
end
$$;

revoke all on function public.create_legal_entity(text, public.business_stage, public.formation_status, text, text, date) from public, anon;
grant execute on function public.create_legal_entity(text, public.business_stage, public.formation_status, text, text, date) to authenticated;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.portfolio_owners enable row level security;
alter table public.parties enable row level security;
alter table public.entity_types enable row level security;
alter table public.legal_entities enable row level security;
alter table public.entity_tax_profiles enable row level security;
alter table public.entity_identifiers enable row level security;
alter table public.addresses enable row level security;
alter table public.contacts enable row level security;
alter table public.registered_agents enable row level security;
alter table public.jurisdiction_registrations enable row level security;
alter table public.ownership_interests enable row level security;
alter table public.products enable row level security;
alter table public.entity_memberships enable row level security;
alter table public.audit_log enable row level security;

-- Nothing is reachable by the anonymous role.
revoke all on all tables in schema public from anon;

-- portfolio_owners: you can see whether you are one. Managed by service role only.
create policy portfolio_owners_self on public.portfolio_owners
  for select to authenticated using (user_id = auth.uid() and private.is_mfa_session());
revoke insert, update, delete on public.portfolio_owners from authenticated;

-- entity types: readable by any MFA session; custom types added by portfolio owners.
create policy entity_types_read on public.entity_types
  for select to authenticated using (private.is_mfa_session());
create policy entity_types_insert on public.entity_types
  for insert to authenticated with check (public.is_portfolio_owner() and not is_system);
revoke update, delete on public.entity_types from authenticated;

-- parties
-- The direct column checks matter for INSERT ... RETURNING, where the new row
-- is not yet visible to the lookup inside can_see_party().
create policy parties_read on public.parties
  for select to authenticated
  using ((private.is_mfa_session() and (created_by = auth.uid() or user_id = auth.uid()))
         or public.can_see_party(id));
create policy parties_insert_person on public.parties
  for insert to authenticated
  with check (private.is_mfa_session() and kind = 'person' and created_by = auth.uid()
              and (user_id is null or user_id = auth.uid()));
create policy parties_update on public.parties
  for update to authenticated
  using ((kind = 'person' and created_by = auth.uid() and private.is_mfa_session())
         or (kind = 'entity' and public.has_entity_role(id, 'owner')))
  with check ((kind = 'person' and created_by = auth.uid())
              or (kind = 'entity' and public.has_entity_role(id, 'owner')));
revoke delete on public.parties from authenticated;

-- legal entities: created through create_legal_entity(); never deleted (close them instead).
create policy legal_entities_read on public.legal_entities
  for select to authenticated using (public.has_entity_role(id, 'viewer'));
create policy legal_entities_update on public.legal_entities
  for update to authenticated
  using (public.has_entity_role(id, 'owner'))
  with check (public.has_entity_role(id, 'owner'));
revoke insert, delete on public.legal_entities from authenticated;

-- Entity-scoped detail tables: read for any member, write for owners.
do $$
declare t text;
begin
  foreach t in array array['entity_tax_profiles', 'entity_identifiers', 'addresses', 'contacts',
                           'registered_agents', 'jurisdiction_registrations', 'products']
  loop
    execute format('create policy %1$s_read on public.%1$I for select to authenticated
                      using (public.has_entity_role(entity_id, ''viewer''))', t);
    execute format('create policy %1$s_insert on public.%1$I for insert to authenticated
                      with check (public.has_entity_role(entity_id, ''owner''))', t);
    execute format('create policy %1$s_update on public.%1$I for update to authenticated
                      using (public.has_entity_role(entity_id, ''owner''))
                      with check (public.has_entity_role(entity_id, ''owner''))', t);
    execute format('create policy %1$s_delete on public.%1$I for delete to authenticated
                      using (public.has_entity_role(entity_id, ''owner''))', t);
  end loop;
end $$;

-- Tax profiles are dated history: no deletes.
drop policy entity_tax_profiles_delete on public.entity_tax_profiles;
revoke delete on public.entity_tax_profiles from authenticated;

-- EIN and identifiers: viewers and employees do not see them.
drop policy entity_identifiers_read on public.entity_identifiers;
create policy entity_identifiers_read on public.entity_identifiers
  for select to authenticated using (public.has_entity_role(entity_id, 'accountant'));

-- ownership: readable by members of the owned entity; written by its owners; never deleted.
create policy ownership_read on public.ownership_interests
  for select to authenticated using (public.has_entity_role(owned_entity_id, 'viewer'));
create policy ownership_insert on public.ownership_interests
  for insert to authenticated
  with check (public.has_entity_role(owned_entity_id, 'owner') and public.can_see_party(owner_party_id));
create policy ownership_update on public.ownership_interests
  for update to authenticated
  using (public.has_entity_role(owned_entity_id, 'owner'))
  with check (public.has_entity_role(owned_entity_id, 'owner'));
revoke delete on public.ownership_interests from authenticated;

-- memberships: you see your own; entity owners see and manage the entity's.
create policy memberships_read on public.entity_memberships
  for select to authenticated
  using ((user_id = auth.uid() and private.is_mfa_session()) or public.has_entity_role(entity_id, 'owner'));
create policy memberships_insert on public.entity_memberships
  for insert to authenticated with check (public.has_entity_role(entity_id, 'owner'));
create policy memberships_update on public.entity_memberships
  for update to authenticated
  using (public.has_entity_role(entity_id, 'owner'))
  with check (public.has_entity_role(entity_id, 'owner'));
create policy memberships_delete on public.entity_memberships
  for delete to authenticated
  using (public.has_entity_role(entity_id, 'owner') and user_id <> auth.uid());

-- audit log: readable by owners and accountants of the entity; written only by triggers.
create policy audit_read on public.audit_log
  for select to authenticated
  using ((entity_id is not null and public.has_entity_role(entity_id, 'accountant'))
         or (entity_id is null and actor_user_id = auth.uid() and private.is_mfa_session()));
revoke insert, update, delete, truncate on public.audit_log from authenticated, anon, service_role;
