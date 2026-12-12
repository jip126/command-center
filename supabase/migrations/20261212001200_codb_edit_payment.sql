-- CODB (Patrick 2026-12-12): change a bill after it was logged (month, amount,
-- date paid, paid from, owner treatment). Nothing is overwritten in the books:
-- the old entries are reversed and the bill is recorded again, and the bill's
-- attached copy moves to the new record. The old payment is marked replaced.

alter table public.shared_bill_payments
  add column if not exists replaced_by uuid references public.shared_bill_payments (id);

create or replace function public.update_shared_bill_payment(
  p_payment uuid, p_date date, p_amount_minor bigint, p_account uuid, p_owner_treatment text default null, p_period date default null
)
-- Security definer only to mark the old payment replaced; every step checks the caller (auth.uid()).
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  old public.shared_bill_payments;
  due date;
  docs jsonb;
  fresh uuid;
  txn uuid;
  d record;
begin
  select * into old from public.shared_bill_payments where id = p_payment and voided_at is null;
  if old.id is null or not public.can_manage_shared_bill(old.bill_id) then
    raise exception 'Payment not found or not accessible' using errcode = 'no_data_found';
  end if;
  -- The attached bill, per business, to carry over.
  select coalesce(jsonb_object_agg(entity_id::text, receipt_document_id), '{}'::jsonb) into docs
    from public.expense_details
   where source_transaction_id = old.source_transaction_id and status = 'posted' and receipt_document_id is not null;
  -- Editing is not a new payment, so the next due date stays where it was.
  select next_due_date into due from public.shared_bills where id = old.bill_id;

  perform public.void_shared_bill_payment(old.id);
  fresh := public.pay_shared_bill(old.bill_id, p_date, p_amount_minor, p_account, p_owner_treatment,
                                  coalesce(p_period, old.period_month));
  update public.shared_bills set next_due_date = due where id = old.bill_id;
  update public.shared_bill_payments set replaced_by = fresh where id = old.id;

  select source_transaction_id into txn from public.shared_bill_payments where id = fresh;
  for d in select id, entity_id from public.expense_details where source_transaction_id = txn and status = 'posted' loop
    if docs ? d.entity_id::text then
      perform public.attach_receipt(d.id, (docs ->> d.entity_id::text)::uuid);
    end if;
  end loop;
  return fresh;
end $$;

revoke all on function public.update_shared_bill_payment(uuid, date, bigint, uuid, text, date) from public, anon;
grant execute on function public.update_shared_bill_payment(uuid, date, bigint, uuid, text, date) to authenticated;

-- The status view gains replaced_by and the paying account, so the app can hide
-- replaced rows and prefill an edit. (Columns are appended at the end.)
create or replace view public.shared_bill_payment_status with (security_invoker = true) as
select p.id as payment_id, p.bill_id, p.period_month, p.paid_on, p.amount_minor, p.source_transaction_id, p.voided_at,
       exists (select 1 from public.expense_details d where d.source_transaction_id = p.source_transaction_id
                 and d.status = 'posted' and d.receipt_document_id is not null) as has_bill,
       p.replaced_by,
       t.financial_account_id,
       (select d.owner_treatment from public.expense_details d where d.source_transaction_id = p.source_transaction_id
         order by d.line_no limit 1) as owner_treatment
  from public.shared_bill_payments p
  left join public.source_transactions t on t.id = p.source_transaction_id;
