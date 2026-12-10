-- Trips as Patrick described them (2026-12-10, second pass): a trip spans a start
-- and end date; within it are travel days, each with its legs and miles. Each
-- travel day is expensed at the mileage rate for its year. Also removes (voids,
-- with reversing entries) the trips logged earlier for The Inspector's Gadget, at
-- Patrick's request.

create table public.trips (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id),
  start_date date not null,
  end_date date not null,
  purpose text not null check (length(trim(purpose)) > 0),
  met_with text,
  discussed text,
  status text not null default 'posted' check (status in ('posted', 'voided')),
  voided_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  check (end_date >= start_date)
);
create table public.trip_days (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips (id),
  entity_id uuid not null references public.legal_entities (id),
  travel_date date not null,
  legs jsonb not null check (jsonb_typeof(legs) = 'array' and jsonb_array_length(legs) > 0),
  miles_tenths int not null check (miles_tenths > 0),
  rate_tenth_cents int not null,
  amount_minor bigint not null,
  expense_detail_id uuid not null unique references public.expense_details (id),
  unique (trip_id, travel_date)
);
create index trips_entity_idx on public.trips (entity_id, start_date);
alter table public.trips enable row level security;
alter table public.trip_days enable row level security;
create policy trips_read on public.trips for select to authenticated using (public.has_entity_role(entity_id, 'viewer'));
create policy trip_days_read on public.trip_days for select to authenticated using (public.has_entity_role(entity_id, 'viewer'));
revoke insert, update, delete on public.trips, public.trip_days from authenticated; -- through the functions below

-- p_days: [{"date": "2026-12-08", "legs": [{"from": "Home", "to": "Studio", "miles_tenths": 123}, ...]}, ...]
create or replace function public.record_trip(
  p_entity uuid, p_start date, p_end date, p_purpose text, p_days jsonb,
  p_met_with text default null, p_discussed text default null, p_owner_treatment text default 'due_to_owner'
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  trip uuid;
  day jsonb;
  d date;
  miles int;
  rate int;
  amount bigint;
  acct uuid;
  category uuid;
  detail uuid;
begin
  if not public.has_entity_role(p_entity, 'accountant') then
    raise exception 'You cannot log trips for this business' using errcode = 'insufficient_privilege';
  end if;
  if p_purpose is null or trim(p_purpose) = '' then
    raise exception 'Enter the purpose of the trip' using errcode = 'check_violation';
  end if;
  if p_end < p_start then
    raise exception 'The trip ends before it starts' using errcode = 'check_violation';
  end if;
  if p_days is null or jsonb_typeof(p_days) <> 'array' or jsonb_array_length(p_days) = 0 then
    raise exception 'Add at least one travel day' using errcode = 'check_violation';
  end if;
  select id into category from public.accounts where entity_id = p_entity and code = '7040' and is_active;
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

  insert into public.trips (entity_id, start_date, end_date, purpose, met_with, discussed, created_by)
  values (p_entity, p_start, p_end, trim(p_purpose), nullif(trim(coalesce(p_met_with, '')), ''), nullif(trim(coalesce(p_discussed, '')), ''), auth.uid())
  returning id into trip;

  for day in select * from jsonb_array_elements(p_days) loop
    d := (day ->> 'date')::date;
    if d is null or d < p_start or d > p_end then
      raise exception 'Each travel day must fall within the trip dates' using errcode = 'check_violation';
    end if;
    if jsonb_typeof(day -> 'legs') <> 'array' or jsonb_array_length(day -> 'legs') = 0 then
      raise exception 'Each travel day needs at least one leg' using errcode = 'check_violation';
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
                'Mileage: ' || trim(p_purpose) || ' (' || trim(to_char(miles / 10.0, 'FM999990.0')) || ' mi at ' || trim(to_char(rate / 10.0, 'FM990.0')) || ' cents)',
                p_entity, category, null, null, p_owner_treatment, null, null, false);
    insert into public.trip_days (trip_id, entity_id, travel_date, legs, miles_tenths, rate_tenth_cents, amount_minor, expense_detail_id)
    values (trip, p_entity, d, day -> 'legs', miles, rate, amount, detail);
  end loop;
  return trip;
end $$;
revoke all on function public.record_trip(uuid, date, date, text, jsonb, text, text, text) from public, anon;
grant execute on function public.record_trip(uuid, date, date, text, jsonb, text, text, text) to authenticated;

-- Voids a trip's expenses with reversing entries (nothing is deleted) and takes the
-- personal-vehicle rows out of the review queue.
create or replace function private.void_trip_expense(p_detail uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  d public.expense_details;
  e uuid;
begin
  select * into d from public.expense_details where id = p_detail and status = 'posted';
  if d.id is null then return; end if;
  foreach e in array d.journal_entry_ids loop
    perform public.reverse_journal_entry(e, null, 'Void: ' || p_reason);
  end loop;
  update public.expense_details set status = 'voided' where id = d.id;
  update public.source_transactions set review_status = 'ignored' where id = d.source_transaction_id;
end $$;
revoke all on function private.void_trip_expense(uuid, text) from public, anon, authenticated;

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
  for x in select expense_detail_id from public.trip_days where trip_id = t.id loop
    perform private.void_trip_expense(x, coalesce(p_reason, 'trip removed'));
  end loop;
  update public.trips set status = 'voided', voided_at = now() where id = t.id;
end $$;
revoke all on function public.void_trip(uuid, text) from public, anon;
grant execute on function public.void_trip(uuid, text) to authenticated;

create view public.trip_log with (security_invoker = true) as
select t.*, coalesce(sum(d.miles_tenths), 0)::int as miles_tenths, coalesce(sum(d.amount_minor), 0)::bigint as amount_minor,
       coalesce(jsonb_agg(jsonb_build_object('date', d.travel_date, 'legs', d.legs, 'miles_tenths', d.miles_tenths,
                                             'rate_tenth_cents', d.rate_tenth_cents, 'amount_minor', d.amount_minor)
                          order by d.travel_date) filter (where d.id is not null), '[]') as days
  from public.trips t left join public.trip_days d on d.trip_id = t.id
 group by t.id;
grant select on public.trip_log to authenticated;

-- The single-day form is replaced by trips with travel days.
drop function public.record_vehicle_trip(uuid, date, text, jsonb, text, text, text);

-- Remove the trips already logged for The Inspector's Gadget (Patrick's request).
do $$
declare x uuid;
begin
  for x in select v.expense_detail_id from public.vehicle_trips v
            join public.legal_entities e on e.id = v.entity_id
            join public.expense_details d on d.id = v.expense_detail_id
           where e.legal_name ilike '%inspector%gadget%' and d.status = 'posted' loop
    perform private.void_trip_expense(x, 'trip removed at the owner''s request');
  end loop;
end $$;

-- Carry every other trip still posted into the new log as a one-day trip, so the
-- expense it already posted stays visible and removable.
do $$
declare v record; trip uuid;
begin
  for v in select vt.* from public.vehicle_trips vt
             join public.expense_details d on d.id = vt.expense_detail_id
            where d.status = 'posted'
              and not exists (select 1 from public.trip_days td where td.expense_detail_id = vt.expense_detail_id) loop
    insert into public.trips (entity_id, start_date, end_date, purpose, met_with, discussed, created_by)
    values (v.entity_id, v.trip_date, v.trip_date, v.purpose, v.met_with, v.discussed, v.created_by)
    returning id into trip;
    insert into public.trip_days (trip_id, entity_id, travel_date, legs, miles_tenths, rate_tenth_cents, amount_minor, expense_detail_id)
    values (trip, v.entity_id, v.trip_date,
            coalesce(nullif(v.legs, '[]'::jsonb),
                     jsonb_build_array(jsonb_build_object('from', coalesce(v.origin, 'Start'), 'to', coalesce(v.destination, 'End'), 'miles_tenths', v.miles_tenths))),
            v.miles_tenths, v.rate_tenth_cents, v.amount_minor, v.expense_detail_id);
  end loop;
end $$;
