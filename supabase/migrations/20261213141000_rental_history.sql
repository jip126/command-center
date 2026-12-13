-- Rental history Patrick gave 2026-12-13 for 5210 American Holly Ln:
--  * Rent is $2,000 a month, paid on the 1st every month of the lease so far (May-Dec 2026).
--  * Lawn care $50/month, cleaning $161/month, mortgage payment $1,650/month.
--  * Electricity is Dominion Energy; Internet (AT&T) is a bill too.
--  * Water and sewer payments from his payment history; the $745.72 payment on 2026-11-12 was a
--    catch-up after an autopay error, spread evenly over the months it covered (Jun-Nov 2026).
--  * AT&T internet bills Apr-Sep 2026 and Dominion Energy bills May-Nov 2026 from his screenshots.
-- Runs once: skipped if any rent has been logged for the property already.
do $$
declare
  p uuid;
  b_water uuid; b_elec uuid; b_net uuid;
  m date;
begin
  select id into p from public.rental_properties where address_line1 = '5210 American Holly Ln';
  if p is null or exists (select 1 from public.rental_entries where property_id = p and category = 'rent') then
    return;
  end if;

  update public.rental_properties
     set monthly_rent_minor = 200000, rent_due_day = 1, mortgage_payment_minor = 165000
   where id = p;

  update public.rental_bills set usual_amount_minor = 5000 where property_id = p and name = 'Lawn care';
  update public.rental_bills set usual_amount_minor = 16100 where property_id = p and name = 'Cleaning';
  update public.rental_bills set vendor = 'Dominion Energy' where property_id = p and name = 'Electricity';
  insert into public.rental_bills (property_id, name, vendor, category, usual_amount_minor, frequency)
  select p, 'Internet', 'AT&T', 'utilities', 9028, 'monthly'
   where not exists (select 1 from public.rental_bills where property_id = p and name = 'Internet');

  select id into b_water from public.rental_bills where property_id = p and name = 'Water and sewer';
  select id into b_elec from public.rental_bills where property_id = p and name = 'Electricity';
  select id into b_net from public.rental_bills where property_id = p and name = 'Internet';

  -- Rent: $2,000 on the 1st of each month, May through December 2026.
  for m in select generate_series(date '2026-05-01', date '2026-12-01', interval '1 month')::date loop
    insert into public.rental_entries (property_id, entry_date, category, amount_minor, payee, memo, period_month)
    values (p, m, 'rent', 200000, 'Tenant', 'Rent', m);
  end loop;

  -- Water and sewer.
  insert into public.rental_entries (property_id, entry_date, category, amount_minor, payee, memo, bill_id, period_month) values
    (p, '2026-04-16', 'utilities', 11788, null, 'Water and sewer', b_water, '2026-04-01'),
    (p, '2026-05-11', 'utilities', 12256, null, 'Water and sewer', b_water, '2026-05-01'),
    (p, '2026-12-11', 'utilities', 11320, null, 'Water and sewer', b_water, '2026-12-01');
  -- $745.72 catch-up over Jun-Nov: 4 x $124.29 + 2 x $124.28.
  insert into public.rental_entries (property_id, entry_date, category, amount_minor, payee, memo, bill_id, period_month)
  select p, '2026-11-12', 'utilities', case when k < 4 then 12429 else 12428 end, null,
         format('Water and sewer (catch-up payment of $745.72 after autopay error, %s of 6)', k + 1), b_water,
         (date '2026-06-01' + make_interval(months => k))::date
    from generate_series(0, 5) k;

  -- AT&T internet, $90.28 per billing period (dated the last day of each period).
  insert into public.rental_entries (property_id, entry_date, category, amount_minor, payee, memo, bill_id, period_month)
  select p, (date '2026-05-08' + make_interval(months => k))::date, 'utilities', 9028, 'AT&T',
         format('Internet, %s', to_char(date '2026-04-09' + make_interval(months => k), 'Mon DD') || ' - '
                || to_char(date '2026-05-08' + make_interval(months => k), 'Mon DD')),
         b_net, (date '2026-04-01' + make_interval(months => k))::date
    from generate_series(0, 5) k;

  -- Dominion Energy electric bills, dated the last day of the bill month.
  insert into public.rental_entries (property_id, entry_date, category, amount_minor, payee, memo, bill_id, period_month)
  select p, (x.month + interval '1 month' - interval '1 day')::date, 'utilities', x.amount, 'Dominion Energy',
         'Electricity', b_elec, x.month
    from (values (date '2026-05-01', 15895), (date '2026-06-01', 23450), (date '2026-07-01', 31504),
                 (date '2026-08-01', 32011), (date '2026-09-01', 29782), (date '2026-10-01', 22110),
                 (date '2026-11-01', 15378)) as x(month, amount);
end $$;
