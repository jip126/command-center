-- Full business trips (Patrick, 2026-12-11): a trip has a name, the places it covers
-- (cities, states, countries) and how you got there (driving, flying or other).
-- Inside it sit every cost of the trip: drive days with mileage (as before),
-- flights, lodging, meals, ground transport and anything else. Each cost is posted
-- as its own expense in the right travel or meals category, and can carry its own
-- receipt. Trips stay open: costs can be added later or removed one by one.

alter table public.trips
  add column name text,
  add column travel_mode text not null default 'drive' check (travel_mode in ('drive', 'fly', 'other')),
  add column locations jsonb not null default '[]' check (jsonb_typeof(locations) = 'array');

-- A removed drive day may be logged again, so uniqueness is checked against the
-- days still on the trip (inside save_trip) instead of by a constraint.
alter table public.trip_days drop constraint if exists trip_days_trip_id_travel_date_key;

create table public.trip_items (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips (id),
  entity_id uuid not null references public.legal_entities (id),
  kind text not null check (kind in ('flight', 'lodging', 'meal', 'ground', 'other')),
  item_date date not null,
  amount_minor bigint not null check (amount_minor > 0),
  vendor text,
  description text not null,
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
  expense_detail_id uuid not null unique references public.expense_details (id),
  created_at timestamptz not null default now()
);
create index trip_items_trip_idx on public.trip_items (trip_id);
alter table public.trip_items enable row level security;
create policy trip_items_read on public.trip_items for select to authenticated using (public.has_entity_role(entity_id, 'viewer'));
revoke insert, update, delete on public.trip_items from authenticated;

-- Category codes for each kind of trip cost (chart of accounts migration 1200).
create or replace function private.trip_item_category(p_kind text, p_details jsonb)
returns text language sql immutable as $$
  select case p_kind
    when 'flight' then '7000'
    when 'lodging' then '7010'
    when 'meal' then case when coalesce((p_details ->> 'with_client')::boolean, false) then '7110' else '7120' end
    when 'ground' then case when p_details ->> 'type' = 'rideshare' then '7020' else '7030' end
    else '7050' end
$$;

revoke all on function private.trip_item_category(text, jsonb) from public, anon, authenticated;

-- Creates a trip (p_trip null) or updates one and adds costs to it.
-- p_info: {"name","purpose","start","end","mode","locations":[{"city","region","country"}],"met_with","discussed"}
-- p_days: [{"date","legs":[{"from","to","miles_tenths"}]}]
-- p_items: [{"kind","date","amount_minor","account","vendor","description","details":{},"category_code"}]
-- Returns {"trip": id, "days": [expense detail ids], "items": [expense detail ids]} in input order.
create or replace function public.save_trip(
  p_trip uuid, p_entity uuid, p_info jsonb, p_days jsonb default '[]', p_items jsonb default '[]',
  p_owner_treatment text default 'due_to_owner'
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  t public.trips;
  s date := (p_info ->> 'start')::date;
  e date := (p_info ->> 'end')::date;
  v_purpose text := nullif(trim(coalesce(p_info ->> 'purpose', '')), '');
  mode text := coalesce(nullif(p_info ->> 'mode', ''), 'drive');
  locs jsonb := coalesce(p_info -> 'locations', '[]');
  day jsonb;
  item jsonb;
  d date;
  miles int;
  rate int;
  amount bigint;
  acct uuid;
  fa public.financial_accounts;
  category uuid;
  v_code text;
  detail uuid;
  label text;
  day_ids jsonb := '[]';
  item_ids jsonb := '[]';
begin
  if p_trip is not null then
    select * into t from public.trips where id = p_trip and status = 'posted';
    if t.id is null or not public.has_entity_role(t.entity_id, 'accountant') then
      raise exception 'Trip not found or not accessible' using errcode = 'no_data_found';
    end if;
  elsif not public.has_entity_role(p_entity, 'accountant') then
    raise exception 'You cannot log trips for this business' using errcode = 'insufficient_privilege';
  end if;
  if v_purpose is null then
    raise exception 'Enter the business purpose of the trip' using errcode = 'check_violation';
  end if;
  if s is null or e is null or e < s then
    raise exception 'The trip ends before it starts' using errcode = 'check_violation';
  end if;
  if mode not in ('drive', 'fly', 'other') then
    raise exception 'Choose how you are traveling' using errcode = 'check_violation';
  end if;
  if jsonb_typeof(locs) <> 'array' then locs := '[]'; end if;

  if t.id is null then
    insert into public.trips (entity_id, start_date, end_date, purpose, met_with, discussed, name, travel_mode, locations, created_by)
    values (p_entity, s, e, v_purpose, nullif(trim(coalesce(p_info ->> 'met_with', '')), ''), nullif(trim(coalesce(p_info ->> 'discussed', '')), ''),
            nullif(trim(coalesce(p_info ->> 'name', '')), ''), mode, locs, auth.uid())
    returning * into t;
  else
    if exists (select 1 from public.trip_days td join public.expense_details x on x.id = td.expense_detail_id
                where td.trip_id = t.id and x.status = 'posted' and (td.travel_date < s or td.travel_date > e)) then
      raise exception 'A drive day already on this trip falls outside the new dates. Remove it first.' using errcode = 'check_violation';
    end if;
    update public.trips set start_date = s, end_date = e, purpose = v_purpose,
           met_with = nullif(trim(coalesce(p_info ->> 'met_with', '')), ''), discussed = nullif(trim(coalesce(p_info ->> 'discussed', '')), ''),
           name = nullif(trim(coalesce(p_info ->> 'name', '')), ''), travel_mode = mode, locations = locs
     where id = t.id returning * into t;
  end if;
  label := coalesce(t.name, t.purpose);

  -- Drive days, at the mileage rate for each day's year.
  if p_days is not null and jsonb_typeof(p_days) = 'array' and jsonb_array_length(p_days) > 0 then
    select id into category from public.accounts where entity_id = t.entity_id and code = '7040' and is_active;
    if category is null then
      raise exception 'This business has no mileage category (7040)' using errcode = 'check_violation';
    end if;
    select id into acct from public.financial_accounts
     where ownership = 'personal' and created_by = auth.uid() and is_active and notes = 'Personal vehicle (mileage)' limit 1;
    if acct is null then
      insert into public.financial_accounts (ownership, entity_id, nickname, account_type, institution, notes, created_by)
      values ('personal', null, 'Personal vehicle', 'other', 'Personal', 'Personal vehicle (mileage)', auth.uid())
      returning id into acct;
    end if;
    for day in select * from jsonb_array_elements(p_days) loop
      d := (day ->> 'date')::date;
      if d is null or d < t.start_date or d > t.end_date then
        raise exception 'Each drive day must fall within the trip dates' using errcode = 'check_violation';
      end if;
      if exists (select 1 from public.trip_days td join public.expense_details x on x.id = td.expense_detail_id
                  where td.trip_id = t.id and td.travel_date = d and x.status = 'posted') then
        raise exception 'This trip already has a drive day on %. Remove it first or add the legs to it.', to_char(d, 'Mon DD') using errcode = 'check_violation';
      end if;
      if jsonb_typeof(day -> 'legs') <> 'array' or jsonb_array_length(day -> 'legs') = 0 then
        raise exception 'Each drive day needs at least one leg' using errcode = 'check_violation';
      end if;
      if exists (select 1 from jsonb_array_elements(day -> 'legs') l
                  where coalesce((l ->> 'miles_tenths')::int, 0) <= 0
                     or coalesce(trim(l ->> 'from'), '') = '' or coalesce(trim(l ->> 'to'), '') = '') then
        raise exception 'Each leg needs a start, an end and its miles' using errcode = 'check_violation';
      end if;
      select sum((l ->> 'miles_tenths')::int) into miles from jsonb_array_elements(day -> 'legs') l;
      select rate_tenth_cents into rate from public.mileage_rates where year = extract(year from d)::int;
      if rate is null then
        raise exception 'No mileage rate is set for %. Add it under Settings.', extract(year from d)::int using errcode = 'check_violation';
      end if;
      amount := (miles::bigint * rate + 50) / 100;
      detail := public.record_manual_expense(acct, d, amount,
                  'Mileage: ' || label || ' (' || trim(to_char(miles / 10.0, 'FM999990.0')) || ' mi at ' || trim(to_char(rate / 10.0, 'FM990.0')) || ' cents)',
                  t.entity_id, category, null, null, p_owner_treatment, null, null, false);
      insert into public.trip_days (trip_id, entity_id, travel_date, legs, miles_tenths, rate_tenth_cents, amount_minor, expense_detail_id)
      values (t.id, t.entity_id, d, day -> 'legs', miles, rate, amount, detail);
      day_ids := day_ids || to_jsonb(detail);
    end loop;
  end if;

  -- Flights, lodging, meals, ground transport and other costs.
  if p_items is not null and jsonb_typeof(p_items) = 'array' then
    for item in select * from jsonb_array_elements(p_items) loop
      if coalesce(item ->> 'kind', '') not in ('flight', 'lodging', 'meal', 'ground', 'other') then
        raise exception 'Unknown kind of trip cost' using errcode = 'check_violation';
      end if;
      amount := (item ->> 'amount_minor')::bigint;
      if amount is null or amount <= 0 then
        raise exception 'Each trip cost needs its amount' using errcode = 'check_violation';
      end if;
      d := (item ->> 'date')::date;
      if d is null then
        raise exception 'Each trip cost needs the date it was charged' using errcode = 'check_violation';
      end if;
      select * into fa from public.financial_accounts where id = (item ->> 'account')::uuid;
      if fa.id is null then
        raise exception 'Choose what each trip cost was paid with' using errcode = 'check_violation';
      end if;
      v_code := coalesce(nullif(item ->> 'category_code', ''), private.trip_item_category(item ->> 'kind', coalesce(item -> 'details', '{}')));
      select id into category from public.accounts where entity_id = t.entity_id and code = v_code and is_active;
      if category is null then
        raise exception 'This business has no category with code %', v_code using errcode = 'check_violation';
      end if;
      detail := public.record_manual_expense(fa.id, d, amount,
                  coalesce(nullif(trim(item ->> 'description'), ''), initcap(item ->> 'kind')) || ' (trip: ' || label || ')',
                  t.entity_id, category, null, nullif(trim(coalesce(item ->> 'vendor', '')), ''),
                  case when fa.ownership = 'personal' then p_owner_treatment end, null, null, false);
      insert into public.trip_items (trip_id, entity_id, kind, item_date, amount_minor, vendor, description, details, expense_detail_id)
      values (t.id, t.entity_id, item ->> 'kind', d, amount, nullif(trim(coalesce(item ->> 'vendor', '')), ''),
              coalesce(nullif(trim(item ->> 'description'), ''), initcap(item ->> 'kind')),
              case when jsonb_typeof(item -> 'details') = 'object' then item -> 'details' else '{}' end, detail);
      item_ids := item_ids || to_jsonb(detail);
    end loop;
  end if;
  return jsonb_build_object('trip', t.id, 'days', day_ids, 'items', item_ids);
end $$;
revoke all on function public.save_trip(uuid, uuid, jsonb, jsonb, jsonb, text) from public, anon;
grant execute on function public.save_trip(uuid, uuid, jsonb, jsonb, jsonb, text) to authenticated;

-- Removes one cost (a drive day, flight, stay, meal...) from a trip: its expense is
-- voided with reversing entries; nothing is deleted.
create or replace function public.remove_trip_cost(p_detail uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare ent uuid;
begin
  select entity_id into ent from public.trip_days where expense_detail_id = p_detail
  union all select entity_id from public.trip_items where expense_detail_id = p_detail limit 1;
  if ent is null or not public.has_entity_role(ent, 'accountant') then
    raise exception 'Trip cost not found or not accessible' using errcode = 'no_data_found';
  end if;
  perform private.void_trip_expense(p_detail, 'removed from the trip');
end $$;
revoke all on function public.remove_trip_cost(uuid) from public, anon;
grant execute on function public.remove_trip_cost(uuid) to authenticated;

create or replace function public.void_trip(p_trip uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  t public.trips;
  x uuid;
begin
  select * into t from public.trips where id = p_trip and status = 'posted';
  if t.id is null or not public.has_entity_role(t.entity_id, 'accountant') then
    raise exception 'Trip not found or not accessible' using errcode = 'no_data_found';
  end if;
  for x in select expense_detail_id from public.trip_days where trip_id = t.id
           union all select expense_detail_id from public.trip_items where trip_id = t.id loop
    perform private.void_trip_expense(x, coalesce(p_reason, 'trip removed'));
  end loop;
  update public.trips set status = 'voided', voided_at = now() where id = t.id;
end $$;

-- The trip log: each trip with the costs still on it (voided costs drop out, however
-- they were voided).
drop view public.trip_log;
create view public.trip_log with (security_invoker = true) as
select t.id, t.entity_id, t.start_date, t.end_date, t.purpose, t.met_with, t.discussed, t.status, t.voided_at, t.created_by, t.created_at,
       t.name, t.travel_mode, t.locations,
       coalesce(dd.miles_tenths, 0)::int as miles_tenths,
       (coalesce(dd.amount_minor, 0) + coalesce(ii.amount_minor, 0))::bigint as amount_minor,
       coalesce(dd.days, '[]') as days,
       coalesce(ii.items, '[]') as items
  from public.trips t
  left join lateral (
    select sum(d.miles_tenths) as miles_tenths, sum(d.amount_minor) as amount_minor,
           jsonb_agg(jsonb_build_object('date', d.travel_date, 'legs', d.legs, 'miles_tenths', d.miles_tenths,
                                        'rate_tenth_cents', d.rate_tenth_cents, 'amount_minor', d.amount_minor,
                                        'expense_detail_id', d.expense_detail_id) order by d.travel_date) as days
      from public.trip_days d join public.expense_details x on x.id = d.expense_detail_id and x.status = 'posted'
     where d.trip_id = t.id) dd on true
  left join lateral (
    select sum(i.amount_minor) as amount_minor,
           jsonb_agg(jsonb_build_object('kind', i.kind, 'date', i.item_date, 'amount_minor', i.amount_minor, 'vendor', i.vendor,
                                        'description', i.description, 'details', i.details, 'expense_detail_id', i.expense_detail_id,
                                        'receipt_document_id', x.receipt_document_id, 'paid_from', fa.nickname)
                     order by i.item_date, i.created_at) as items
      from public.trip_items i
      join public.expense_details x on x.id = i.expense_detail_id and x.status = 'posted'
      left join public.source_transactions st on st.id = x.source_transaction_id
      left join public.financial_accounts fa on fa.id = st.financial_account_id
     where i.trip_id = t.id) ii on true;
grant select on public.trip_log to authenticated;
