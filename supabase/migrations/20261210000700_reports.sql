-- M6: reporting helpers and a log of CPA exports.

-- Per-account activity for a business over a date range: balance before the
-- range, debits and credits in it, and the closing balance. Amounts are text
-- so the browser can read them into BigInt without rounding.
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
    ) x on x.account_id = a.id
   where a.entity_id = p_entity
   group by a.id, a.code, a.name, a.account_type, a.subtype
   order by a.code
$$;
revoke all on function public.account_activity(uuid, date, date) from public, anon;
grant execute on function public.account_activity(uuid, date, date) to authenticated;

-- Every CPA export is recorded: who, which businesses, which period, and whether the EIN was included.
create table public.cpa_exports (
  id uuid primary key default gen_random_uuid(),
  entity_ids uuid[] not null check (cardinality(entity_ids) > 0),
  period_from date not null,
  period_to date not null check (period_to >= period_from),
  formats text[] not null,
  included_ein boolean not null default false,
  included_documents boolean not null default false,
  file_name text not null,
  created_by uuid not null default auth.uid() references auth.users (id),
  created_at timestamptz not null default now()
);

create or replace function public.can_export_entities(p_entities uuid[])
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(bool_and(public.has_entity_role(x, 'accountant')), false) from unnest(p_entities) x
$$;
revoke all on function public.can_export_entities(uuid[]) from public, anon;
grant execute on function public.can_export_entities(uuid[]) to authenticated;

alter table public.cpa_exports enable row level security;
create policy cpa_exports_read on public.cpa_exports for select to authenticated
  using (public.can_export_entities(entity_ids));
create policy cpa_exports_insert on public.cpa_exports for insert to authenticated
  with check (created_by = auth.uid() and public.can_export_entities(entity_ids));
revoke update, delete on public.cpa_exports from authenticated;
