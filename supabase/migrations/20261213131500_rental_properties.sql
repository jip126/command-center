-- Rental properties (Patrick 2026-12-13): a house in South Carolina he owns
-- personally, with tenants in it. It is kept apart from the businesses: it has
-- no ledger, takes no share of CODB or card costs and is never a business.
-- Its income and expenses are kept by Schedule E line so they can go to the CPA.

create table public.rental_properties (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  address_line1 text,
  address_line2 text,
  city text,
  region text not null default 'SC',
  postal_code text,
  -- Owned personally (Schedule E on the personal return) unless an LLC holds it.
  ownership text not null default 'personal' check (ownership in ('personal', 'llc')),
  owner_entity_id uuid references public.legal_entities (id),
  property_type text not null default 'single_family'
    check (property_type in ('single_family', 'multi_family', 'condo', 'townhouse', 'other')),
  status text not null default 'rented' check (status in ('rented', 'vacant', 'sold')),
  -- Purchase and depreciation basis. Land is not depreciated.
  purchase_date date,
  placed_in_service_date date,
  purchase_price_minor bigint check (purchase_price_minor is null or purchase_price_minor >= 0),
  closing_costs_minor bigint check (closing_costs_minor is null or closing_costs_minor >= 0),
  land_value_minor bigint check (land_value_minor is null or land_value_minor >= 0),
  -- Lease.
  monthly_rent_minor bigint check (monthly_rent_minor is null or monthly_rent_minor >= 0),
  rent_due_day smallint check (rent_due_day is null or rent_due_day between 1 and 31),
  lease_start date,
  lease_end date,
  security_deposit_minor bigint check (security_deposit_minor is null or security_deposit_minor >= 0),
  managed_by text, -- null = self-managed
  hoa_name text,
  hoa_dues_minor bigint check (hoa_dues_minor is null or hoa_dues_minor >= 0),
  -- Debt (near-zero debt policy): a mortgage needs full details for payoff tracking.
  debt_status text not null default 'unknown' check (debt_status in ('unknown', 'none', 'has_debt')),
  mortgage_lender text,
  mortgage_account_mask text check (mortgage_account_mask is null or mortgage_account_mask ~ '^[0-9A-Za-z]{2,6}$'),
  mortgage_balance_minor bigint check (mortgage_balance_minor is null or mortgage_balance_minor >= 0),
  mortgage_balance_as_of date,
  mortgage_rate_bps integer check (mortgage_rate_bps is null or mortgage_rate_bps between 0 and 5000),
  mortgage_payment_minor bigint check (mortgage_payment_minor is null or mortgage_payment_minor >= 0),
  mortgage_due_day smallint check (mortgage_due_day is null or mortgage_due_day between 1 and 31),
  mortgage_escrow boolean not null default false, -- taxes and insurance paid through escrow
  notes text,
  created_by uuid default auth.uid() references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ownership = 'personal' or owner_entity_id is not null)
);
create trigger rental_properties_touch before update on public.rental_properties
  for each row execute function private.touch_updated_at();

-- Usual bills Patrick pays for the property: utilities, cleaning, lawn care...
create table public.rental_bills (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.rental_properties (id),
  name text not null check (length(trim(name)) > 0),
  vendor text,
  category text not null,
  usual_amount_minor bigint check (usual_amount_minor is null or usual_amount_minor > 0),
  frequency text not null default 'monthly' check (frequency in ('monthly', 'quarterly', 'annual', 'as_needed')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Every dollar in or out. Category decides the Schedule E line (see rentals/categories.ts).
create table public.rental_entries (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.rental_properties (id),
  entry_date date not null,
  category text not null check (category in (
    -- money in
    'rent', 'late_fee', 'other_income', 'deposit_received', 'deposit_kept',
    -- Schedule E expenses
    'advertising', 'travel', 'cleaning', 'lawn_care', 'commissions', 'insurance', 'professional_fees',
    'management', 'mortgage_interest', 'other_interest', 'repairs', 'supplies', 'property_tax',
    'utilities', 'hoa', 'other_expense',
    -- money out that is not a current-year deduction
    'mortgage_principal', 'escrow', 'capital_improvement', 'deposit_returned'
  )),
  amount_minor bigint not null check (amount_minor > 0),
  payee text,
  memo text,
  bill_id uuid references public.rental_bills (id),
  -- The month a bill covers (first of month); defaults to the entry's month.
  period_month date check (period_month is null or extract(day from period_month) = 1),
  -- One mortgage payment split into interest, principal and escrow shares a group.
  group_id uuid,
  receipt_path text,
  receipt_name text,
  voided_at timestamptz,
  created_by uuid default auth.uid() references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index rental_entries_property_date on public.rental_entries (property_id, entry_date);
create trigger rental_entries_touch before update on public.rental_entries
  for each row execute function private.touch_updated_at();

alter table public.rental_properties enable row level security;
alter table public.rental_bills enable row level security;
alter table public.rental_entries enable row level security;
revoke all on public.rental_properties, public.rental_bills, public.rental_entries from anon;

-- Personal property: only the portfolio owner (signed in with MFA) sees or changes it.
create policy rental_properties_all on public.rental_properties for all to authenticated
  using (public.is_portfolio_owner()) with check (public.is_portfolio_owner());
create policy rental_bills_all on public.rental_bills for all to authenticated
  using (public.is_portfolio_owner()) with check (public.is_portfolio_owner());
create policy rental_entries_read on public.rental_entries for select to authenticated using (public.is_portfolio_owner());
create policy rental_entries_insert on public.rental_entries for insert to authenticated with check (public.is_portfolio_owner());
create policy rental_entries_update on public.rental_entries for update to authenticated
  using (public.is_portfolio_owner()) with check (public.is_portfolio_owner());
-- Entries are removed by setting voided_at, so the history stays.
revoke delete on public.rental_properties, public.rental_entries from authenticated;

-- Receipts and bills for the property, in their own private bucket:
-- "<property_id>/<uuid>/<file name>". Files are never changed or deleted from the app.
insert into storage.buckets (id, name, public, file_size_limit)
values ('rental-files', 'rental-files', false, 52428800)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

create policy rental_files_read on storage.objects for select to authenticated
  using (bucket_id = 'rental-files' and public.is_portfolio_owner());
create policy rental_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'rental-files' and public.is_portfolio_owner()
              and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[^/]+$');

-- The CPA export log also records rental properties; an export may hold only those.
alter table public.cpa_exports add column rental_property_ids uuid[] not null default '{}';
alter table public.cpa_exports drop constraint cpa_exports_entity_ids_check;
alter table public.cpa_exports add constraint cpa_exports_has_something
  check (cardinality(entity_ids) > 0 or cardinality(rental_property_ids) > 0);

drop policy cpa_exports_read on public.cpa_exports;
drop policy cpa_exports_insert on public.cpa_exports;
create policy cpa_exports_read on public.cpa_exports for select to authenticated
  using ((cardinality(entity_ids) = 0 or public.can_export_entities(entity_ids))
         and (cardinality(rental_property_ids) = 0 or public.is_portfolio_owner()));
create policy cpa_exports_insert on public.cpa_exports for insert to authenticated
  with check (created_by = auth.uid()
              and (cardinality(entity_ids) = 0 or public.can_export_entities(entity_ids))
              and (cardinality(rental_property_ids) = 0 or public.is_portfolio_owner()));

-- Patrick's house in Ladson, SC (details he gave 2026-12-13). Added once; edited in the app after that.
insert into public.rental_properties (name, address_line1, city, region, postal_code, ownership, status, purchase_date,
  monthly_rent_minor, rent_due_day, lease_start, lease_end, managed_by, debt_status, mortgage_lender, created_by)
select 'American Holly Ln', '5210 American Holly Ln', 'Ladson', 'SC', null, 'personal', 'rented', date '2018-10-31',
       250000, 1, date '2026-05-01', date '2027-04-30', null, 'has_debt', 'Freedom Home Mortgage', null
 where not exists (select 1 from public.rental_properties);

-- The bills Patrick pays there: all utilities, cleaning and lawn care.
insert into public.rental_bills (property_id, name, category, frequency)
select p.id, b.name, b.category, b.frequency
  from public.rental_properties p
 cross join (values ('Electricity', 'utilities', 'monthly'), ('Water and sewer', 'utilities', 'monthly'),
                    ('Trash', 'utilities', 'monthly'), ('Cleaning', 'cleaning', 'monthly'),
                    ('Lawn care', 'lawn_care', 'monthly')) as b(name, category, frequency)
 where p.name = 'American Holly Ln' and p.address_line1 = '5210 American Holly Ln'
   and not exists (select 1 from public.rental_bills);
