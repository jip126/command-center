-- Receipts and bills live on the expense (or CODB bill) they belong to, not in a
-- business's Documents. The file itself is still a private document row (so
-- storage, access rules, backups and the CPA export keep working); the app just
-- lists category 'receipt' documents with expenses instead of under Documents.

-- 1. Anything already attached to an expense is a receipt, whatever it was filed as.
--    Files saved by the app as "Receipt: ..." or "Bill: ..." are receipts too.
update public.documents d
   set category = 'receipt'
 where d.category <> 'receipt'
   and (exists (select 1 from public.expense_details e where e.receipt_document_id = d.id)
        or d.title like 'Receipt: %' or d.title like 'Bill: %');

-- 2. Attaching a file to an expense files it as a receipt.
create or replace function public.attach_receipt(p_detail uuid, p_document uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  ent uuid;
begin
  select entity_id into ent from public.expense_details where id = p_detail;
  if ent is null or not public.has_entity_role(ent, 'accountant') then
    raise exception 'Expense not found or not accessible' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.documents d where d.id = p_document and d.entity_id = ent)
     or not public.can_write_document(p_document) then
    raise exception 'The receipt must be a document of the same business' using errcode = 'check_violation';
  end if;
  update public.expense_details set receipt_document_id = p_document where id = p_detail;
  update public.documents set category = 'receipt' where id = p_document and category <> 'receipt';
  insert into public.document_links (document_id, entity_id, target_kind, target_id)
  values (p_document, ent, 'expense_detail', p_detail)
  on conflict (document_id, target_kind, target_id) do nothing;
end
$$;
revoke all on function public.attach_receipt(uuid, uuid) from public, anon;
grant execute on function public.attach_receipt(uuid, uuid) to authenticated;

-- 3. Receipts that have never been on an expense, so they can be attached from the
--    Expenses tab instead of sitting in Documents.
create view public.unattached_receipts with (security_invoker = true) as
select d.id, d.entity_id, d.title, d.document_date, d.created_at
  from public.documents d
 where d.category = 'receipt' and d.archived_at is null
   and not exists (select 1 from public.expense_details e where e.receipt_document_id = d.id)
   -- a receipt that was on an expense and later replaced stays put away
   and not exists (select 1 from public.document_links l where l.document_id = d.id and l.target_kind = 'expense_detail');
revoke all on public.unattached_receipts from anon;
grant select on public.unattached_receipts to authenticated;

-- 4. CODB payments say which file is the bill, so it can be opened from the grid.
--    (Same columns as before, bill_document_id appended at the end.)
create or replace view public.shared_bill_payment_status with (security_invoker = true) as
select p.id as payment_id, p.bill_id, p.period_month, p.paid_on, p.amount_minor, p.source_transaction_id, p.voided_at,
       exists (select 1 from public.expense_details d where d.source_transaction_id = p.source_transaction_id
                 and d.status = 'posted' and d.receipt_document_id is not null) as has_bill,
       p.replaced_by,
       t.financial_account_id,
       (select d.owner_treatment from public.expense_details d where d.source_transaction_id = p.source_transaction_id
         order by d.line_no limit 1) as owner_treatment,
       (select d.receipt_document_id from public.expense_details d where d.source_transaction_id = p.source_transaction_id
           and d.status = 'posted' and d.receipt_document_id is not null
         order by d.line_no limit 1) as bill_document_id
  from public.shared_bill_payments p
  left join public.source_transactions t on t.id = p.source_transaction_id;
