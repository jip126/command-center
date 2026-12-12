-- Columbia Gas is a heating bill (Patrick 2026-12-12). Bills from Columbia Gas that
-- were logged under the Water/sewer CODB item (7450) move to the Heating item (7460):
-- each payment is reversed and recorded again under Heating (the reversal pairs stay
-- hidden and out of CPA reports), its bill copies move with it, and the Heating
-- item's vendor becomes Columbia Gas so the app can spot its bills later.

-- Moves one logged CODB payment to another bill item: same date paid, amount,
-- account, owner treatment and month. Each business's attached bill moves along.
create function private.move_bill_payment(p_payment uuid, p_to_bill uuid)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  old public.shared_bill_payments;
  src public.shared_bills;
  dst public.shared_bills;
  t public.source_transactions;
  owner text;
  docs jsonb;
  due_src date;
  due_dst date;
  fresh uuid;
  txn uuid;
  d record;
begin
  select * into old from public.shared_bill_payments where id = p_payment and voided_at is null;
  select * into src from public.shared_bills where id = old.bill_id;
  select * into dst from public.shared_bills where id = p_to_bill;
  select * into t from public.source_transactions where id = old.source_transaction_id;
  select dd.owner_treatment into owner from public.expense_details dd
   where dd.source_transaction_id = t.id and dd.status = 'posted' order by dd.line_no limit 1;
  select coalesce(jsonb_object_agg(entity_id::text, receipt_document_id), '{}'::jsonb) into docs
    from public.expense_details
   where source_transaction_id = t.id and status = 'posted' and receipt_document_id is not null;
  due_src := src.next_due_date;
  due_dst := dst.next_due_date;

  perform public.void_shared_bill_payment(old.id);
  fresh := public.pay_shared_bill(dst.id, old.paid_on, old.amount_minor, t.financial_account_id, owner, old.period_month);
  update public.shared_bill_payments set replaced_by = fresh where id = old.id;
  -- Moving old bills is not a new payment: due dates stay where they were.
  update public.shared_bills set next_due_date = due_src where id = src.id;
  update public.shared_bills set next_due_date = due_dst where id = dst.id;

  select source_transaction_id into txn from public.shared_bill_payments where id = fresh;
  for d in select id, entity_id from public.expense_details where source_transaction_id = txn and status = 'posted' loop
    if docs ? d.entity_id::text then
      perform public.attach_receipt(d.id, (docs ->> d.entity_id::text)::uuid);
    end if;
  end loop;
  -- The bill copies are titled "Bill: <item> <month>".
  update public.documents
     set title = 'Bill: ' || dst.name || substr(title, length('Bill: ' || src.name) + 1)
   where id in (select (v)::uuid from jsonb_each_text(docs) as x(k, v))
     and title like 'Bill: ' || src.name || '%';
  return fresh;
end
$$;
revoke all on function private.move_bill_payment(uuid, uuid) from public, anon, authenticated;

do $$
declare
  owner_id uuid;
  heat public.shared_bills;
  water public.shared_bills;
  gp record;
  moved int := 0;
  first_month date;
begin
  select user_id into owner_id from public.portfolio_owners order by user_id limit 1;
  if owner_id is null then
    return;
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  -- Payments on a Water/sewer item that are Columbia Gas bills: by the item's vendor,
  -- the payment's payee or description, or the attached bill's title or file name.
  create temporary table gas_payments on commit drop as
  select p.id, p.bill_id, p.period_month
    from public.shared_bill_payments p
    join public.shared_bills b on b.id = p.bill_id
    join public.source_transactions t on t.id = p.source_transaction_id
   where p.voided_at is null and b.category_code = '7450'
     and (b.vendor ilike '%columbia%gas%' or t.payee ilike '%columbia%gas%' or t.description ilike '%columbia%gas%'
          or exists (select 1 from public.expense_details d
                       left join public.documents doc on doc.id = d.receipt_document_id
                       left join public.document_versions v on v.document_id = doc.id
                      where d.source_transaction_id = t.id and d.status = 'posted'
                        and (d.vendor ilike '%columbia%gas%' or d.notes ilike '%columbia%gas%'
                             or doc.title ilike '%columbia%gas%' or v.file_name ilike '%columbia%gas%'
                             or replace(v.file_name, ' ', '') ilike '%columbiagas%')));

  -- The Heating item: an existing one (one already for Columbia Gas first), or a new
  -- one set up like the Water/sewer item.
  select * into heat from public.shared_bills
   where category_code = '7460' and status <> 'ended'
   order by (vendor ilike '%columbia%gas%') desc nulls last, created_at limit 1;
  if heat.id is null and exists (select 1 from gas_payments) then
    select b.* into water from public.shared_bills b where b.id = (select bill_id from gas_payments limit 1);
    insert into public.shared_bills (name, vendor, category_code, typical_amount_minor, billing_frequency, next_due_date,
                                     paying_financial_account_id, split_method, status, tracked_since, needs_bill, created_by)
    values ('Heating', 'Columbia Gas', '7460', null, water.billing_frequency, null,
            water.paying_financial_account_id, water.split_method, 'active', water.tracked_since, true, owner_id)
    returning * into heat;
    insert into public.shared_bill_members (bill_id, entity_id, weight)
    select heat.id, m.entity_id, m.weight from public.shared_bill_members m where m.bill_id = water.id;
  end if;

  if heat.id is not null then
    update public.shared_bills set vendor = 'Columbia Gas' where id = heat.id and coalesce(vendor, '') = '';
    select min(period_month) into first_month from gas_payments;
    if first_month is not null then
      update public.shared_bills set tracked_since = least(tracked_since, first_month) where id = heat.id;
    end if;
    for gp in select * from gas_payments order by period_month loop
      perform private.move_bill_payment(gp.id, heat.id);
      moved := moved + 1;
    end loop;
    -- Columbia Gas is no longer a Water/sewer vendor.
    update public.shared_bills set vendor = null where category_code = '7450' and vendor ilike '%columbia%gas%';
  end if;

  raise notice 'Columbia Gas: moved % bill payment(s) from Water/sewer to Heating', moved;
  perform set_config('request.jwt.claims', '', true);
end
$$;
