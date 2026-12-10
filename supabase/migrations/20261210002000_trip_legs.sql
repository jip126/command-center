-- Trips as Patrick described them (2026-12-10): a trip has a purpose, who he met
-- with, what was discussed, and its travel legs with miles per leg. The total
-- miles are expensed at the year's rate. Gas is no longer captured.

alter table public.vehicle_trips
  add column met_with text,
  add column discussed text,
  add column legs jsonb not null default '[]'::jsonb check (jsonb_typeof(legs) = 'array');

drop view public.vehicle_trip_log;
create view public.vehicle_trip_log with (security_invoker = true) as
select t.*, d.status as expense_status
  from public.vehicle_trips t join public.expense_details d on d.id = t.expense_detail_id;
grant select on public.vehicle_trip_log to authenticated;

drop function public.record_vehicle_trip(uuid, date, int, text, text, text, boolean, int, int, bigint, text);

-- p_legs: [{"from": "Home", "to": "Studio", "miles_tenths": 123}, ...]
create function public.record_vehicle_trip(
  p_entity uuid, p_date date, p_purpose text, p_legs jsonb,
  p_met_with text default null, p_discussed text default null, p_owner_treatment text default 'due_to_owner'
)
returns uuid language plpgsql set search_path = '' as $$
declare
  rate int;
  miles int;
  amount bigint;
  acct uuid;
  category uuid;
  detail uuid;
  trip uuid;
  label text;
  n int;
begin
  if p_purpose is null or trim(p_purpose) = '' then
    raise exception 'Enter the purpose of the trip' using errcode = 'check_violation';
  end if;
  if p_legs is null or jsonb_typeof(p_legs) <> 'array' or jsonb_array_length(p_legs) = 0 then
    raise exception 'Add at least one leg of the trip' using errcode = 'check_violation';
  end if;
  select count(*), sum((l ->> 'miles_tenths')::int) into n, miles from jsonb_array_elements(p_legs) l;
  if exists (select 1 from jsonb_array_elements(p_legs) l
              where coalesce((l ->> 'miles_tenths')::int, 0) <= 0
                 or coalesce(trim(l ->> 'from'), '') = '' or coalesce(trim(l ->> 'to'), '') = '') then
    raise exception 'Each leg needs a start, an end and its miles' using errcode = 'check_violation';
  end if;
  select rate_tenth_cents into rate from public.mileage_rates where year = extract(year from p_date)::int;
  if rate is null then
    raise exception 'No mileage rate is set for %. Add it under Settings.', extract(year from p_date)::int using errcode = 'check_violation';
  end if;
  amount := (miles::bigint * rate + 50) / 100;

  select id into acct from public.financial_accounts
   where ownership = 'personal' and created_by = auth.uid() and is_active and notes = 'Personal vehicle (mileage)' limit 1;
  if acct is null then
    insert into public.financial_accounts (ownership, entity_id, nickname, account_type, institution, notes)
    values ('personal', null, 'Personal vehicle', 'other', 'Personal', 'Personal vehicle (mileage)')
    returning id into acct;
  end if;
  select id into category from public.accounts where entity_id = p_entity and code = '7040' and is_active;
  if category is null then
    raise exception 'This business has no mileage category (7040)' using errcode = 'check_violation';
  end if;

  label := 'Mileage: ' || trim(p_purpose) || ' (' || trim(to_char(miles / 10.0, 'FM999990.0')) || ' mi at '
           || trim(to_char(rate / 10.0, 'FM990.0')) || ' cents)';
  detail := public.record_manual_expense(acct, p_date, amount, label, p_entity, category, null, null,
                                         p_owner_treatment, null, nullif(trim(coalesce(p_met_with, '')), ''), false);
  insert into public.vehicle_trips (entity_id, expense_detail_id, trip_date, origin, destination, purpose, miles_tenths,
                                    rate_tenth_cents, amount_minor, met_with, discussed, legs)
  values (p_entity, detail, p_date, trim(p_legs -> 0 ->> 'from'), trim(p_legs -> (n - 1) ->> 'to'), trim(p_purpose), miles,
          rate, amount, nullif(trim(coalesce(p_met_with, '')), ''), nullif(trim(coalesce(p_discussed, '')), ''), p_legs)
  returning id into trip;
  return trip;
end $$;
revoke all on function public.record_vehicle_trip(uuid, date, text, jsonb, text, text, text) from public, anon;
grant execute on function public.record_vehicle_trip(uuid, date, text, jsonb, text, text, text) to authenticated;
