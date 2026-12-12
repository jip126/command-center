-- Edit a logged expense (Patrick, 2026-12-12). The old ledger entries are reversed
-- and the expense is posted again with the new details; nothing is deleted.
-- Business, category, product, vendor, notes and how a personal payment is
-- recorded can always change. Date, amount, paid-from and description can change
-- only for expenses entered in the app (bank-file rows keep the bank's values),
-- and not for one line of a split receipt (use Split) or a mileage day (its
-- amount comes from the miles).
create or replace function public.edit_expense(
  p_detail uuid, p_entity uuid, p_expense_account uuid, p_product uuid default null, p_vendor text default null,
  p_owner_treatment text default null, p_notes text default null,
  p_date date default null, p_amount_minor bigint default null, p_account uuid default null, p_description text default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  d public.expense_details;
  t public.source_transactions;
  e uuid;
  lines int;
  money_changes boolean;
  occ int;
  fpr text;
  new_id uuid;
  descr text;
begin
  select * into d from public.expense_details where id = p_detail and status = 'posted';
  if d.id is null or not public.has_entity_role(d.entity_id, 'accountant') then
    raise exception 'Expense not found or not accessible' using errcode = 'no_data_found';
  end if;
  select * into t from public.source_transactions where id = d.source_transaction_id;
  select count(*) into lines from public.expense_details where source_transaction_id = t.id and status = 'posted';
  descr := coalesce(nullif(trim(coalesce(p_description, '')), ''), t.description);
  money_changes := (p_date is not null and p_date <> t.transaction_date)
                or (p_amount_minor is not null and -p_amount_minor <> t.amount_minor)
                or (p_account is not null and p_account <> t.financial_account_id)
                or descr <> t.description;
  if money_changes then
    if t.source <> 'manual' then
      raise exception 'This expense came from a bank file, so its date, amount and account stay as the bank shows them' using errcode = 'check_violation';
    end if;
    if lines > 1 then
      raise exception 'This is one line of a split receipt. Change its amounts with Split.' using errcode = 'check_violation';
    end if;
    if exists (select 1 from public.trip_days where expense_detail_id = d.id)
       and ((p_amount_minor is not null and -p_amount_minor <> t.amount_minor) or (p_account is not null and p_account <> t.financial_account_id)) then
      raise exception 'A mileage day''s amount comes from its miles. Remove the drive day from the trip and add it again.' using errcode = 'check_violation';
    end if;
    if p_amount_minor is not null and p_amount_minor <= 0 then
      raise exception 'Enter the amount spent as a positive number' using errcode = 'check_violation';
    end if;
    if p_account is not null and not public.can_access_financial_account(p_account, 'accountant') then
      raise exception 'Financial account not found or not accessible' using errcode = 'insufficient_privilege';
    end if;
  end if;

  -- Reverse the old line.
  foreach e in array d.journal_entry_ids loop
    perform public.reverse_journal_entry(e, null, 'Edited');
  end loop;
  update public.expense_details set status = 'voided' where id = d.id;

  if money_changes then
    fpr := public.transaction_fingerprint(coalesce(p_date, t.transaction_date), coalesce(-p_amount_minor, t.amount_minor), descr);
    select coalesce(max(occurrence), 0) + 1 into occ from public.source_transactions
     where financial_account_id = coalesce(p_account, t.financial_account_id) and fingerprint = fpr and id <> t.id;
    update public.source_transactions
       set transaction_date = coalesce(p_date, t.transaction_date), amount_minor = coalesce(-p_amount_minor, t.amount_minor),
           financial_account_id = coalesce(p_account, t.financial_account_id), description = descr,
           payee = nullif(trim(coalesce(p_vendor, '')), ''), fingerprint = fpr, occurrence = occ
     where id = t.id;
  end if;

  new_id := private.post_expense_part(t.id, p_entity, p_expense_account, p_product, nullif(trim(coalesce(p_vendor, '')), ''),
              p_owner_treatment, d.tax_label, nullif(trim(coalesce(p_notes, '')), ''), d.is_recurring, d.amount_minor, d.line_no);

  -- Keep the receipt and any trip it belongs to.
  update public.expense_details set receipt_document_id = d.receipt_document_id where id = new_id;
  if d.receipt_document_id is not null then
    insert into public.document_links (document_id, entity_id, target_kind, target_id)
    select d.receipt_document_id, p_entity, 'expense_detail', new_id
     where exists (select 1 from public.documents x where x.id = d.receipt_document_id and x.entity_id = p_entity)
    on conflict (document_id, target_kind, target_id) do nothing;
  end if;
  update public.trip_days set expense_detail_id = new_id, travel_date = coalesce(p_date, travel_date) where expense_detail_id = d.id;
  update public.trip_items set expense_detail_id = new_id, item_date = coalesce(p_date, item_date),
         amount_minor = coalesce(p_amount_minor, amount_minor), vendor = nullif(trim(coalesce(p_vendor, '')), '')
   where expense_detail_id = d.id;
  return new_id;
end $$;
revoke all on function public.edit_expense(uuid, uuid, uuid, uuid, text, text, text, date, bigint, uuid, text) from public, anon;
grant execute on function public.edit_expense(uuid, uuid, uuid, uuid, text, text, text, date, bigint, uuid, text) to authenticated;
