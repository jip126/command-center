-- Subscription tiers and add-on / in-app purchases for each product, with
-- subscriber and purchase figures (still group totals only) per offering.

create table public.product_offerings (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id) on delete restrict,
  product_id uuid not null references public.products (id) on delete restrict,
  kind text not null check (kind in ('subscription', 'add_on')),
  name text not null check (length(trim(name)) > 0),
  price_minor bigint check (price_minor is null or price_minor >= 0),
  currency char(3) not null default 'USD',
  billing text not null check (billing in ('weekly', 'monthly', 'quarterly', 'annual', 'one_time', 'consumable', 'other')),
  store_sku text,
  is_active boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  unique (product_id, name),
  check (kind = 'add_on' or billing not in ('one_time', 'consumable'))
);

create or replace function private.check_offering()
returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.products p where p.id = new.product_id and p.entity_id = new.entity_id) then
    raise exception 'The product must belong to the same business' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger product_offerings_check before insert or update on public.product_offerings
  for each row execute function private.check_offering();

alter table public.product_offerings enable row level security;
create policy product_offerings_read on public.product_offerings for select to authenticated
  using (public.has_entity_role(entity_id, 'viewer'));
create policy product_offerings_write on public.product_offerings for all to authenticated
  using (public.has_entity_role(entity_id, 'partner')) with check (public.has_entity_role(entity_id, 'partner'));
revoke delete on public.product_offerings from authenticated; -- retire with is_active instead
create trigger audit_product_offerings after insert or update or delete on public.product_offerings
  for each row execute function private.write_audit('entity_id');

-- Figures can be for one offering; purchases and buyers apply to add-ons.
alter table public.subscriber_metrics
  add column offering_id uuid references public.product_offerings (id),
  add column purchases int check (purchases is null or purchases >= 0),
  add column buyers int check (buyers is null or buyers >= 0);

drop index public.subscriber_metrics_key;
create unique index subscriber_metrics_key on public.subscriber_metrics
  (entity_id, coalesce(product_id, '00000000-0000-0000-0000-000000000000'::uuid),
   coalesce(offering_id, '00000000-0000-0000-0000-000000000000'::uuid), source, period_start, period_end, dimension, dimension_value);

create or replace function private.check_subscriber_metric()
returns trigger language plpgsql set search_path = '' as $$
declare
  off public.product_offerings;
begin
  if new.offering_id is not null then
    select * into off from public.product_offerings where id = new.offering_id;
    if off.entity_id <> new.entity_id then
      raise exception 'The offering must belong to the same business' using errcode = 'check_violation';
    end if;
    new.product_id := off.product_id;
  end if;
  if new.product_id is not null and not exists (
       select 1 from public.products p where p.id = new.product_id and p.entity_id = new.entity_id) then
    raise exception 'The product must belong to the same business' using errcode = 'check_violation';
  end if;
  new.dimension_value := trim(new.dimension_value);
  return new;
end $$;

drop function public.import_subscriber_metrics(uuid, uuid, text, date, date, text, jsonb, text, text);

-- Replaces one report slice (offering, source, period, breakdown) in one step.
-- p_rows: [{"value": "Canada", "active": 41, "new": 5, "cancelled": 2, "trial": 3, "purchases": 9, "buyers": 7, "revenue_minor": "12345"}]
create or replace function public.import_subscriber_metrics(
  p_offering uuid, p_source text, p_start date, p_end date, p_dimension text, p_rows jsonb,
  p_currency text default 'USD', p_file_name text default null
)
returns int
language plpgsql
set search_path = ''
as $$
declare
  off public.product_offerings;
  n int;
begin
  select * into off from public.product_offerings where id = p_offering;
  if off.id is null then
    raise exception 'Offering not found';
  end if;
  delete from public.subscriber_metrics
   where offering_id = p_offering and source = p_source
     and period_start = p_start and period_end = p_end and dimension = p_dimension;
  insert into public.subscriber_metrics (entity_id, product_id, offering_id, source, period_start, period_end, dimension, dimension_value,
                                         active_subscribers, new_subscribers, cancelled_subscribers, trial_subscribers,
                                         purchases, buyers, revenue_minor, currency, import_file_name)
  select off.entity_id, off.product_id, off.id, p_source, p_start, p_end, p_dimension,
         case when p_dimension = 'total' then '' else coalesce(r ->> 'value', '') end,
         (r ->> 'active')::int, (r ->> 'new')::int, (r ->> 'cancelled')::int, (r ->> 'trial')::int,
         (r ->> 'purchases')::int, (r ->> 'buyers')::int, (r ->> 'revenue_minor')::bigint, p_currency, p_file_name
    from jsonb_array_elements(p_rows) r;
  get diagnostics n = row_count;
  return n;
end
$$;
revoke all on function public.import_subscriber_metrics(uuid, text, date, date, text, jsonb, text, text) from public, anon;
grant execute on function public.import_subscriber_metrics(uuid, text, date, date, text, jsonb, text, text) to authenticated;
grant execute on all functions in schema private to authenticated, service_role;
