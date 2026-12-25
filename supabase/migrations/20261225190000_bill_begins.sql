-- The month a CODB bill begins (shared_bills.tracked_since) decides which months can
-- be flagged as missing (Patrick 2026-12-25). Moving it later also clears "bill not
-- logged" bell alerts already raised for months before it.
create or replace function private.clear_alerts_before_bill_begins()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.notifications n
   where n.kind = 'codb_missing'
     and n.dedupe_key like 'codb_missing:' || new.id || ':%'
     and right(n.dedupe_key, 7) < to_char(new.tracked_since, 'YYYY-MM');
  return null;
end
$$;
revoke all on function private.clear_alerts_before_bill_begins() from public;

create trigger shared_bills_begins_clears_alerts
  after update of tracked_since on public.shared_bills
  for each row when (new.tracked_since > old.tracked_since)
  execute function private.clear_alerts_before_bill_begins();
