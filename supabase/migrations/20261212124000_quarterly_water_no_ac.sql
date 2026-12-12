-- CODB (Patrick 2026-12-12):
-- 1. Water and sewer is billed every 3 months; the latest bill was Oct 13, 2026, so
--    the next is due about Jan 13, 2027. The app expects it every third month in
--    step with that date, and doesn't flag the months between. A quarterly bill
--    counts, for which businesses share it, by the month it was billed in, like a
--    monthly bill (a business formed by the end of that month shares it).
-- 2. Air conditioning is no longer a CODB item. Any bills logged under it are
--    removed the usual way (reversed; the pairs stay hidden and out of CPA reports),
--    and the item is ended. An item that never had a bill is deleted.

update public.shared_bills
   set billing_frequency = 'quarterly', next_due_date = '2027-01-13'
 where category_code = '7450' and status <> 'ended';

do $$
declare
  owner_id uuid;
  b record;
  p record;
  removed int := 0;
begin
  select user_id into owner_id from public.portfolio_owners order by user_id limit 1;
  if owner_id is not null then
    perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  end if;
  for b in select * from public.shared_bills where category_code = '7470' loop
    if exists (select 1 from public.shared_bill_payments x where x.bill_id = b.id) then
      for p in select * from public.shared_bill_payments x where x.bill_id = b.id and x.voided_at is null loop
        perform public.void_shared_bill_payment(p.id);
        removed := removed + 1;
      end loop;
      update public.shared_bills set status = 'ended', next_due_date = null where id = b.id;
    else
      delete from public.shared_bill_members where bill_id = b.id;
      delete from public.shared_bills where id = b.id;
    end if;
  end loop;
  raise notice 'Air conditioning: % bill(s) removed', removed;
  perform set_config('request.jwt.claims', '', true);
end
$$;
