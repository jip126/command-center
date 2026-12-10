-- Replaces the management allocation of a transaction or subscription in one
-- transaction, so the exact-total check sees the set and its lines together.
-- Runs with the caller's rights: RLS decides what may be written.
create or replace function public.save_allocation(
  p_transaction uuid, p_subscription uuid, p_method text, p_total_minor bigint, p_lines jsonb
)
returns uuid language plpgsql set search_path = '' as $$
declare
  sid uuid;
begin
  if (p_transaction is null) = (p_subscription is null) then
    raise exception 'Allocate either a transaction or a subscription' using errcode = 'check_violation';
  end if;
  delete from public.allocation_sets
   where (p_transaction is not null and source_transaction_id = p_transaction)
      or (p_subscription is not null and subscription_id = p_subscription);
  if p_lines is null or jsonb_array_length(p_lines) = 0 then
    return null;
  end if;
  set constraints public.allocation_lines_total, public.allocation_sets_total deferred;
  insert into public.allocation_sets (source_transaction_id, subscription_id, method, total_minor, created_by)
  values (p_transaction, p_subscription, p_method, p_total_minor, auth.uid())
  returning id into sid;
  insert into public.allocation_lines (allocation_set_id, entity_id, product_id, amount_minor, weight)
  select sid, (l ->> 'entity_id')::uuid, nullif(l ->> 'product_id', '')::uuid, (l ->> 'amount_minor')::bigint,
         nullif(l ->> 'weight', '')::numeric
    from jsonb_array_elements(p_lines) l;
  -- Check the totals now, then return to the default (checked at commit).
  set constraints public.allocation_lines_total, public.allocation_sets_total immediate;
  set constraints public.allocation_lines_total, public.allocation_sets_total deferred;
  return sid;
end $$;

revoke all on function public.save_allocation(uuid, uuid, text, bigint, jsonb) from public, anon;
grant execute on function public.save_allocation(uuid, uuid, text, bigint, jsonb) to authenticated;
