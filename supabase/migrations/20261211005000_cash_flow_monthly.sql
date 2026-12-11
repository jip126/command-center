-- Profitability on the Dashboard (Patrick 2026-12-11): each business's revenue versus
-- expenses by month, so lifetime and calendar-year standing and the trend toward
-- profit can be shown without fetching every transaction. Same rules as the Cash Flow
-- tab: possible duplicates are left out; unsorted deposits and withdrawals count.
create view public.cash_flow_monthly with (security_invoker = true) as
select entity_id,
       to_char(date_trunc('month', item_date), 'YYYY-MM') as month,
       coalesce(sum(amount_minor) filter (where direction = 'in'), 0)::bigint as in_minor,
       coalesce(sum(amount_minor) filter (where direction = 'out'), 0)::bigint as out_minor
  from public.cash_flow_items
 where status <> 'possible_duplicate' and entity_id is not null
 group by entity_id, date_trunc('month', item_date);

grant select on public.cash_flow_monthly to authenticated;
