-- Subscribers to the business's own products, as aggregate counts only.
-- Rows are group totals (for example "Canada: 41 active subscribers") imported
-- from App Store Connect, Google Play, Stripe or analytics exports. No names,
-- emails, device IDs or precise locations are stored.

create table public.subscriber_metrics (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id) on delete restrict,
  product_id uuid references public.products (id),
  source text not null check (source in ('app_store', 'google_play', 'stripe', 'steam', 'web_analytics', 'manual', 'other')),
  period_start date not null,
  period_end date not null check (period_end >= period_start),
  dimension text not null check (dimension in (
    'total', 'country', 'region', 'city', 'platform', 'device', 'os_version', 'app_version', 'plan',
    'age_band', 'gender', 'language', 'acquisition_channel'
  )),
  dimension_value text not null default '' check (length(dimension_value) <= 120 and dimension_value !~ '@'),
  active_subscribers int check (active_subscribers is null or active_subscribers >= 0),
  new_subscribers int check (new_subscribers is null or new_subscribers >= 0),
  cancelled_subscribers int check (cancelled_subscribers is null or cancelled_subscribers >= 0),
  trial_subscribers int check (trial_subscribers is null or trial_subscribers >= 0),
  revenue_minor bigint,
  currency char(3) not null default 'USD',
  import_file_name text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  check (dimension <> 'total' or dimension_value = '')
);
-- One figure per product, source, period and group; re-importing a report replaces it.
create unique index subscriber_metrics_key on public.subscriber_metrics
  (entity_id, coalesce(product_id, '00000000-0000-0000-0000-000000000000'::uuid), source, period_start, period_end, dimension, dimension_value);

alter table public.subscriber_metrics enable row level security;
create policy subscriber_metrics_read on public.subscriber_metrics for select to authenticated
  using (public.has_entity_role(entity_id, 'viewer'));
create policy subscriber_metrics_insert on public.subscriber_metrics for insert to authenticated
  with check (public.has_entity_role(entity_id, 'partner'));
create policy subscriber_metrics_update on public.subscriber_metrics for update to authenticated
  using (public.has_entity_role(entity_id, 'partner')) with check (public.has_entity_role(entity_id, 'partner'));
create policy subscriber_metrics_delete on public.subscriber_metrics for delete to authenticated
  using (public.has_entity_role(entity_id, 'partner'));

-- Product must belong to the same business.
create or replace function private.check_subscriber_metric()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.product_id is not null and not exists (
       select 1 from public.products p where p.id = new.product_id and p.entity_id = new.entity_id) then
    raise exception 'The product must belong to the same business' using errcode = 'check_violation';
  end if;
  new.dimension_value := trim(new.dimension_value);
  return new;
end $$;
create trigger subscriber_metrics_check before insert or update on public.subscriber_metrics
  for each row execute function private.check_subscriber_metric();

create trigger audit_subscriber_metrics after insert or update or delete on public.subscriber_metrics
  for each row execute function private.write_audit('entity_id');

grant execute on all functions in schema private to authenticated, service_role;

-- Replaces one report slice (business, product, source, period, breakdown) in one step.
-- p_rows: [{"value": "Canada", "active": 41, "new": 5, "cancelled": 2, "trial": 3, "revenue_minor": "12345"}]
create or replace function public.import_subscriber_metrics(
  p_entity uuid, p_product uuid, p_source text, p_start date, p_end date, p_dimension text, p_rows jsonb,
  p_currency text default 'USD', p_file_name text default null
)
returns int
language plpgsql
set search_path = ''
as $$
declare
  n int;
begin
  delete from public.subscriber_metrics
   where entity_id = p_entity and product_id is not distinct from p_product and source = p_source
     and period_start = p_start and period_end = p_end and dimension = p_dimension;
  insert into public.subscriber_metrics (entity_id, product_id, source, period_start, period_end, dimension, dimension_value,
                                         active_subscribers, new_subscribers, cancelled_subscribers, trial_subscribers,
                                         revenue_minor, currency, import_file_name)
  select p_entity, p_product, p_source, p_start, p_end, p_dimension,
         case when p_dimension = 'total' then '' else coalesce(r ->> 'value', '') end,
         (r ->> 'active')::int, (r ->> 'new')::int, (r ->> 'cancelled')::int, (r ->> 'trial')::int,
         (r ->> 'revenue_minor')::bigint, p_currency, p_file_name
    from jsonb_array_elements(p_rows) r;
  get diagnostics n = row_count;
  return n;
end
$$;
revoke all on function public.import_subscriber_metrics(uuid, uuid, text, date, date, text, jsonb, text, text) from public, anon;
grant execute on function public.import_subscriber_metrics(uuid, uuid, text, date, date, text, jsonb, text, text) to authenticated;
