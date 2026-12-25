-- Google Flow AI, expected at $19.99 a month (Patrick 2026-12-25): a new monthly
-- CODB item under AI tools, tracked from December 2026. It starts with the same
-- business and paying account as the AI item already there (Anthropic, else OpenAI,
-- else any other); both can be changed on the item. No payment is logged.
-- Does nothing if a Google Flow item already exists, so it is safe to run again.
do $$
declare
  owner_id uuid;
  like_bill public.shared_bills;
  ent uuid;
  fresh uuid;
begin
  select user_id into owner_id from public.portfolio_owners order by user_id limit 1;
  if owner_id is null
     or exists (select 1 from public.shared_bills where concat_ws(' ', name, vendor) ~* 'google\s*flow') then
    return;
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  select b.* into like_bill from public.shared_bills b
   where b.category_code = '7430' and b.status = 'active'
   order by case when concat_ws(' ', b.name, b.vendor) ~* 'anthropic|claude' then 0
                 when concat_ws(' ', b.name, b.vendor) ~* 'open\s*ai|chat\s*gpt' then 1 else 2 end, b.created_at, b.id
   limit 1;

  insert into public.shared_bills (name, vendor, category_code, typical_amount_minor, billing_frequency,
                                   paying_financial_account_id, tracked_since, created_by)
  values ('Google Flow AI', 'Google Flow', '7430', 1999, 'monthly', like_bill.paying_financial_account_id, '2026-12-01', owner_id)
  returning id into fresh;

  -- The other AI item's business, else the first one formed by the end of December.
  select entity_id into ent from public.shared_bill_members where bill_id = like_bill.id limit 1;
  ent := coalesce(ent, private.bill_business(fresh, '2026-12-31'));
  if ent is not null then
    insert into public.shared_bill_members (bill_id, entity_id) values (fresh, ent);
  end if;

  raise notice 'Google Flow AI added to CODB (business copied from another AI item: %)', like_bill.id is not null;
  perform set_config('request.jwt.claims', '', true);
end
$$;
