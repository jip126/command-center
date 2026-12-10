-- Minimal stand-in for the parts of Supabase that our migrations rely on.
-- Used ONLY for local and CI tests against plain Postgres. Never applied to Supabase.
-- Roles are cluster-wide and test files run in parallel, so tolerate a
-- concurrent creation of the same role.
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    begin
      if not exists (select 1 from pg_roles where rolname = r) then
        execute format('create role %I nologin noinherit', r);
      end if;
    exception when unique_violation or duplicate_object then null;
    end;
  end loop;
  alter role service_role bypassrls;
end $$;

create schema if not exists auth;
create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;

create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text unique
);

create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;

create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
grant usage on schema extensions to anon, authenticated, service_role;
-- Supabase grants table privileges to API roles by default; RLS is the real boundary.
alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated, service_role;
alter default privileges in schema public grant usage, select on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
