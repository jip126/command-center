-- Cash Flow (Patrick 2026-12-10): a management view of money in versus money out
-- for each business. Not a formal statement of cash flows.
--   Money in:  deposits into the business's own accounts (bank import now, Plaid later).
--   Money out: every logged or categorized expense charged to the business, plus
--              withdrawals from its accounts that have not been categorized yet.
-- Transfers, card payments, owner contributions and distributions, ignored rows and
-- pending or removed bank rows never count. An imported withdrawal that looks like an
-- expense already logged by hand (same account, same amount, within 5 days) is shown
-- as a possible duplicate and left out of the totals.
create view public.cash_flow_items with (security_invoker = true) as
select fa.entity_id, t.transaction_date as item_date, 'in'::text as direction,
       case when t.kind is null and t.review_status = 'unreviewed' then 'unreviewed' else 'counted' end as status,
       t.amount_minor, coalesce(nullif(t.description, ''), 'Deposit') as label, t.payee as counterparty,
       t.id as source_transaction_id, fa.nickname as account_name
  from public.source_transactions t
  join public.financial_accounts fa on fa.id = t.financial_account_id
 where fa.ownership = 'business' and fa.entity_id is not null
   and t.amount_minor > 0 and t.status = 'posted' and t.removed_at is null and t.review_status <> 'ignored'
   and (t.kind is null or t.kind in ('income', 'other'))
union all
select r.entity_id, r.entry_date, 'out', 'counted', r.amount_minor, r.account_name, r.vendor,
       r.source_transaction_id, null
  from public.expense_register r
union all
select fa.entity_id, t.transaction_date, 'out',
       case when t.source <> 'manual' and exists (
              select 1 from public.source_transactions m
               where m.financial_account_id = t.financial_account_id and m.source = 'manual' and m.id <> t.id
                 and m.amount_minor = t.amount_minor and m.removed_at is null
                 and abs(m.transaction_date - t.transaction_date) <= 5)
            then 'possible_duplicate' else 'unreviewed' end,
       -t.amount_minor, coalesce(nullif(t.description, ''), 'Withdrawal'), t.payee, t.id, fa.nickname
  from public.source_transactions t
  join public.financial_accounts fa on fa.id = t.financial_account_id
 where fa.ownership = 'business' and fa.entity_id is not null
   and t.amount_minor < 0 and t.status = 'posted' and t.removed_at is null and t.review_status <> 'ignored'
   and t.kind is null
   and not exists (select 1 from public.expense_details d where d.source_transaction_id = t.id and d.status = 'posted');

grant select on public.cash_flow_items to authenticated;
