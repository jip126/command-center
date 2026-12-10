-- Personal vehicle trips (Patrick 2026-12-10): log a business trip in a personal
-- vehicle; the miles are expensed at the standard mileage rate for that year.
-- Gas is kept on the trip for records only: the standard rate already covers it,
-- so it is never expensed as well.

-- Rates in tenths of a cent per mile (72.5 cents = 725), so no floating point.
create table public.mileage_rates (
  year int primary key check (year between 2000 and 2100),
  rate_tenth_cents int not null check (rate_tenth_cents > 0 and rate_tenth_cents < 10000),
  source text,
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now()
);
alter table public.mileage_rates enable row level security;
create policy mileage_rates_read on public.mileage_rates for select to authenticated using (true);
create policy mileage_rates_insert on public.mileage_rates for insert to authenticated with check (public.is_portfolio_owner());
create policy mileage_rates_update on public.mileage_rates for update to authenticated
  using (public.is_portfolio_owner()) with check (public.is_portfolio_owner());
revoke delete on public.mileage_rates from authenticated;
-- IRS business standard mileage rates (IR-2024-312 for 2025, IR-2025-128 for 2026).
insert into public.mileage_rates (year, rate_tenth_cents, source, updated_by) values
  (2025, 700, 'IRS business standard mileage rate', null),
  (2026, 725, 'IRS business standard mileage rate', null);

create table public.vehicle_trips (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.legal_entities (id),
  expense_detail_id uuid not null unique references public.expense_details (id),
  trip_date date not null,
  origin text,
  destination text,
  purpose text not null check (length(trim(purpose)) > 0),
  miles_tenths int not null check (miles_tenths > 0),
  round_trip boolean not null default false,
  odometer_start int check (odometer_start >= 0),
  odometer_end int check (odometer_end >= 0),
  rate_tenth_cents int not null,
  amount_minor bigint not null,
  gas_minor bigint check (gas_minor >= 0),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  check (odometer_end is null or odometer_start is null or odometer_end > odometer_start)
);
create index vehicle_trips_entity_idx on public.vehicle_trips (entity_id, trip_date);
alter table public.vehicle_trips enable row level security;
create policy vehicle_trips_read on public.vehicle_trips for select to authenticated using (public.has_entity_role(entity_id, 'viewer'));
create policy vehicle_trips_insert on public.vehicle_trips for insert to authenticated with check (public.has_entity_role(entity_id, 'accountant'));
revoke update, delete on public.vehicle_trips from authenticated; -- void the expense instead

create or replace function public.record_vehicle_trip(
  p_entity uuid, p_date date, p_miles_tenths int, p_purpose text,
  p_origin text default null, p_destination text default null, p_round_trip boolean default false,
  p_odometer_start int default null, p_odometer_end int default null, p_gas_minor bigint default null,
  p_owner_treatment text default 'due_to_owner'
)
returns uuid language plpgsql set search_path = '' as $$
declare
  rate int;
  amount bigint;
  acct uuid;
  category uuid;
  detail uuid;
  trip uuid;
  label text;
begin
  if p_miles_tenths is null or p_miles_tenths <= 0 then
    raise exception 'Enter the miles driven' using errcode = 'check_violation';
  end if;
  if p_purpose is null or trim(p_purpose) = '' then
    raise exception 'Enter the business purpose of the trip' using errcode = 'check_violation';
  end if;
  select rate_tenth_cents into rate from public.mileage_rates where year = extract(year from p_date)::int;
  if rate is null then
    raise exception 'No mileage rate is set for %. Add it under Settings.', extract(year from p_date)::int using errcode = 'check_violation';
  end if;
  -- miles (tenths) x rate (tenths of a cent) = hundredths of a cent; round half up to cents.
  amount := (p_miles_tenths::bigint * rate + 50) / 100;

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

  label := 'Mileage: ' || coalesce(nullif(trim(p_destination), ''), trim(p_purpose))
           || ' (' || trim(to_char(p_miles_tenths / 10.0, 'FM999990.0')) || ' mi at '
           || trim(to_char(rate / 10.0, 'FM990.0')) || ' cents)';
  detail := public.record_manual_expense(acct, p_date, amount, label, p_entity, category, null, null,
                                         p_owner_treatment, null,
                                         case when p_gas_minor is not null then 'Gas paid (record only, covered by the mileage rate): '
                                              || trim(to_char(p_gas_minor / 100.0, 'FM999999990.00')) end,
                                         false);
  insert into public.vehicle_trips (entity_id, expense_detail_id, trip_date, origin, destination, purpose, miles_tenths,
                                    round_trip, odometer_start, odometer_end, rate_tenth_cents, amount_minor, gas_minor)
  values (p_entity, detail, p_date, nullif(trim(p_origin), ''), nullif(trim(p_destination), ''), trim(p_purpose), p_miles_tenths,
          p_round_trip, p_odometer_start, p_odometer_end, rate, amount, p_gas_minor)
  returning id into trip;
  return trip;
end $$;
revoke all on function public.record_vehicle_trip(uuid, date, int, text, text, text, boolean, int, int, bigint, text) from public, anon;
grant execute on function public.record_vehicle_trip(uuid, date, int, text, text, text, boolean, int, int, bigint, text) to authenticated;

-- Trips with their expense status, for the mileage log.
create view public.vehicle_trip_log with (security_invoker = true) as
select t.*, d.status as expense_status
  from public.vehicle_trips t join public.expense_details d on d.id = t.expense_detail_id;
grant select on public.vehicle_trip_log to authenticated;
