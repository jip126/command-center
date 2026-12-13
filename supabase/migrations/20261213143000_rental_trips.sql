-- Trips to the rental property (Patrick 2026-12-13): same format as business trips
-- (name, dates, places, purpose, drive days with legs at the IRS mileage rate,
-- flights, lodging, meals, getting around, other), but every cost is a rental
-- entry in category 'travel' (Schedule E line 6), not a business expense.
-- Also logs lawn care ($50) and cleaning ($161) for Jan-Nov 2026 and rent for Jan-Apr 2026:
-- the tenants were there before the current lease (Patrick 2026-12-13).

create table public.rental_trips (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.rental_properties (id),
  name text,
  purpose text not null check (length(trim(purpose)) > 0),
  start_date date not null,
  end_date date not null,
  travel_mode text not null default 'drive' check (travel_mode in ('drive', 'fly', 'other')),
  locations jsonb not null default '[]',
  met_with text,
  discussed text,
  voided_at timestamptz,
  created_by uuid default auth.uid() references auth.users (id),
  created_at timestamptz not null default now(),
  check (end_date >= start_date)
);
alter table public.rental_trips enable row level security;
revoke all on public.rental_trips from anon;
revoke delete on public.rental_trips from authenticated;
create policy rental_trips_all on public.rental_trips for all to authenticated
  using (public.is_portfolio_owner()) with check (public.is_portfolio_owner());

alter table public.rental_entries
  add column trip_id uuid references public.rental_trips (id),
  add column trip_kind text check (trip_kind in ('drive', 'flight', 'lodging', 'meal', 'ground', 'other')),
  add column details jsonb;
create index rental_entries_trip on public.rental_entries (trip_id) where trip_id is not null;

-- Creates a trip (p_trip null) or adds to one, like save_trip for businesses.
-- Drive days: miles x that year's mileage rate, rounded like the business trips.
create or replace function public.save_rental_trip(p_trip uuid, p_property uuid, p_info jsonb, p_days jsonb, p_items jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  t public.rental_trips;
  s date := (p_info ->> 'start')::date;
  e date := (p_info ->> 'end')::date;
  v_purpose text := nullif(trim(coalesce(p_info ->> 'purpose', '')), '');
  mode text := coalesce(nullif(p_info ->> 'mode', ''), 'drive');
  locs jsonb := case when jsonb_typeof(p_info -> 'locations') = 'array' then p_info -> 'locations' else '[]' end;
  label text;
  day jsonb; item jsonb; d date; miles int; rate int; amount bigint; new_id uuid;
  day_ids jsonb := '[]'; item_ids jsonb := '[]';
begin
  if not public.is_portfolio_owner() then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if s is null or e is null or e < s then
    raise exception 'The trip has to end on or after the day it starts' using errcode = 'check_violation';
  end if;
  if v_purpose is null then
    raise exception 'Say what the trip was for' using errcode = 'check_violation';
  end if;
  if p_trip is null then
    insert into public.rental_trips (property_id, name, purpose, start_date, end_date, travel_mode, locations, met_with, discussed)
    values (p_property, nullif(trim(coalesce(p_info ->> 'name', '')), ''), v_purpose, s, e, mode, locs,
            nullif(trim(coalesce(p_info ->> 'met_with', '')), ''), nullif(trim(coalesce(p_info ->> 'discussed', '')), ''))
    returning * into t;
  else
    select * into t from public.rental_trips where id = p_trip and voided_at is null;
    if t.id is null then
      raise exception 'Trip not found' using errcode = 'no_data_found';
    end if;
    if exists (select 1 from public.rental_entries x where x.trip_id = t.id and x.voided_at is null
                and x.trip_kind = 'drive' and (x.entry_date < s or x.entry_date > e)) then
      raise exception 'A drive day already on this trip falls outside the new dates. Remove it first.' using errcode = 'check_violation';
    end if;
    update public.rental_trips set name = nullif(trim(coalesce(p_info ->> 'name', '')), ''), purpose = v_purpose,
           start_date = s, end_date = e, travel_mode = mode, locations = locs,
           met_with = nullif(trim(coalesce(p_info ->> 'met_with', '')), ''), discussed = nullif(trim(coalesce(p_info ->> 'discussed', '')), '')
     where id = t.id returning * into t;
  end if;
  label := coalesce(t.name, t.purpose);

  if p_days is not null and jsonb_typeof(p_days) = 'array' then
    for day in select * from jsonb_array_elements(p_days) loop
      d := (day ->> 'date')::date;
      if d is null or d < t.start_date or d > t.end_date then
        raise exception 'Each drive day must fall within the trip dates' using errcode = 'check_violation';
      end if;
      if exists (select 1 from public.rental_entries x where x.trip_id = t.id and x.voided_at is null
                  and x.trip_kind = 'drive' and x.entry_date = d) then
        raise exception 'This trip already has a drive day on %. Remove it first or add the legs to it.', to_char(d, 'Mon DD') using errcode = 'check_violation';
      end if;
      if jsonb_typeof(day -> 'legs') <> 'array' or jsonb_array_length(day -> 'legs') = 0
         or exists (select 1 from jsonb_array_elements(day -> 'legs') l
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
      insert into public.rental_entries (property_id, entry_date, category, amount_minor, payee, memo, trip_id, trip_kind, details)
      values (t.property_id, d, 'travel', amount, 'Personal vehicle',
              'Mileage: ' || label || ' (' || trim(to_char(miles / 10.0, 'FM999990.0')) || ' mi at ' || trim(to_char(rate / 10.0, 'FM990.0')) || ' cents)',
              t.id, 'drive', jsonb_build_object('legs', day -> 'legs', 'miles_tenths', miles, 'rate_tenth_cents', rate))
      returning id into new_id;
      day_ids := day_ids || to_jsonb(new_id);
    end loop;
  end if;

  if p_items is not null and jsonb_typeof(p_items) = 'array' then
    for item in select * from jsonb_array_elements(p_items) loop
      if coalesce(item ->> 'kind', '') not in ('flight', 'lodging', 'meal', 'ground', 'other') then
        raise exception 'Unknown kind of trip cost' using errcode = 'check_violation';
      end if;
      amount := (item ->> 'amount_minor')::bigint;
      d := (item ->> 'date')::date;
      if amount is null or amount <= 0 or d is null then
        raise exception 'Each trip cost needs its amount and date' using errcode = 'check_violation';
      end if;
      insert into public.rental_entries (property_id, entry_date, category, amount_minor, payee, memo, trip_id, trip_kind, details)
      values (t.property_id, d, 'travel', amount, nullif(trim(coalesce(item ->> 'vendor', '')), ''),
              coalesce(nullif(trim(item ->> 'description'), ''), initcap(item ->> 'kind')) || ' (trip: ' || label || ')',
              t.id, item ->> 'kind',
              (case when jsonb_typeof(item -> 'details') = 'object' then item -> 'details' else '{}' end)
                || jsonb_build_object('description', coalesce(nullif(trim(item ->> 'description'), ''), initcap(item ->> 'kind')),
                                      'paid_with', item ->> 'paid_with'))
      returning id into new_id;
      item_ids := item_ids || to_jsonb(new_id);
    end loop;
  end if;
  return jsonb_build_object('trip', t.id, 'days', day_ids, 'items', item_ids);
end $$;
revoke all on function public.save_rental_trip(uuid, uuid, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.save_rental_trip(uuid, uuid, jsonb, jsonb, jsonb) to authenticated;

-- Lawn care and cleaning, Jan-Nov 2026, dated the last day of each month (Patrick 2026-12-13).
do $$
declare
  p uuid; b record; m date;
begin
  select id into p from public.rental_properties where address_line1 = '5210 American Holly Ln';
  if p is null then return; end if;
  for b in select id, name, category, usual_amount_minor from public.rental_bills
            where property_id = p and name in ('Lawn care', 'Cleaning') and usual_amount_minor is not null loop
    if exists (select 1 from public.rental_entries where bill_id = b.id) then continue; end if;
    for m in select generate_series(date '2026-01-01', date '2026-11-01', interval '1 month')::date loop
      insert into public.rental_entries (property_id, entry_date, category, amount_minor, memo, bill_id, period_month)
      values (p, (m + interval '1 month' - interval '1 day')::date, b.category, b.usual_amount_minor, b.name, b.id, m);
    end loop;
  end loop;
  -- Rent $2,000 on the 1st, Jan-Apr 2026 (May-Dec was logged earlier).
  if not exists (select 1 from public.rental_entries where property_id = p and category = 'rent' and period_month = date '2026-01-01') then
    for m in select generate_series(date '2026-01-01', date '2026-04-01', interval '1 month')::date loop
      insert into public.rental_entries (property_id, entry_date, category, amount_minor, payee, memo, period_month)
      values (p, m, 'rent', 200000, 'Tenant', 'Rent', m);
    end loop;
  end if;
end $$;
