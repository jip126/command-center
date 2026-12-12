-- Edit an expense into a shared one, or a shared one back to one business
-- (Patrick, 2026-12-12). Every line of the transaction is reversed, then it is
-- posted again: one line, or several lines that add up to the amount. Nothing is
-- deleted, and the receipt carries over to every new line.
-- p_lines: [{"entity": uuid, "expense_account": uuid, "amount_minor": "1234", "product": uuid|null}]
create or replace function public.reshare_expense(
  p_detail uuid, p_lines jsonb, p_vendor text default null, p_owner_treatment text default null, p_notes text default null,
  p_date date default null, p_amount_minor bigint default null, p_account uuid default null, p_description text default null
)
returns uuid[] language plpgsql security definer set search_path = '' as $$
declare
  d public.expense_details;
  t public.source_transactions;
  x public.expense_details;
  e uuid;
  receipt uuid;
  descr text;
  fpr text;
  occ int;
  out uuid[];
  r jsonb;
  total bigint;
begin
  select * into d from public.expense_details where id = p_detail and status = 'posted';
  if d.id is null or not public.has_entity_role(d.entity_id, 'accountant') then
    raise exception 'Expense not found or not accessible' using errcode = 'no_data_found';
  end if;
  select * into t from public.source_transactions where id = d.source_transaction_id;
  if exists (select 1 from public.expense_details x2 where x2.source_transaction_id = t.id and x2.status = 'posted'
               and (exists (select 1 from public.trip_days where expense_detail_id = x2.id)
                    or exists (select 1 from public.trip_items where expense_detail_id = x2.id))) then
    raise exception 'Trip costs belong to one business. Edit it on its trip instead.' using errcode = 'check_violation';
  end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Choose who the expense belongs to' using errcode = 'check_violation';
  end if;
  for r in select * from jsonb_array_elements(p_lines) loop
    if not public.has_entity_role((r ->> 'entity')::uuid, 'accountant') then
      raise exception 'You cannot post to one of these businesses' using errcode = 'insufficient_privilege';
    end if;
  end loop;

  descr := coalesce(nullif(trim(coalesce(p_description, '')), ''), t.description);
  if (p_date is not null and p_date <> t.transaction_date) or (p_amount_minor is not null and -p_amount_minor <> t.amount_minor)
     or (p_account is not null and p_account <> t.financial_account_id) or descr <> t.description then
    if t.source <> 'manual' then
      raise exception 'This expense came from a bank file, so its date, amount and account stay as the bank shows them' using errcode = 'check_violation';
    end if;
    if p_amount_minor is not null and p_amount_minor <= 0 then
      raise exception 'Enter the amount spent as a positive number' using errcode = 'check_violation';
    end if;
    if p_account is not null and not public.can_access_financial_account(p_account, 'accountant') then
      raise exception 'Financial account not found or not accessible' using errcode = 'insufficient_privilege';
    end if;
    fpr := public.transaction_fingerprint(coalesce(p_date, t.transaction_date), coalesce(-p_amount_minor, t.amount_minor), descr);
    select coalesce(max(occurrence), 0) + 1 into occ from public.source_transactions
     where financial_account_id = coalesce(p_account, t.financial_account_id) and fingerprint = fpr and id <> t.id;
    update public.source_transactions
       set transaction_date = coalesce(p_date, t.transaction_date), amount_minor = coalesce(-p_amount_minor, t.amount_minor),
           financial_account_id = coalesce(p_account, t.financial_account_id), description = descr,
           payee = coalesce(nullif(trim(coalesce(p_vendor, '')), ''), t.payee), fingerprint = fpr, occurrence = occ
     where id = t.id
     returning * into t;
  end if;

  -- Reverse every posted line of the transaction.
  for x in select * from public.expense_details where source_transaction_id = t.id and status = 'posted' loop
    if not public.has_entity_role(x.entity_id, 'accountant') then
      raise exception 'Expense not found or not accessible' using errcode = 'no_data_found';
    end if;
    receipt := coalesce(receipt, x.receipt_document_id);
    foreach e in array x.journal_entry_ids loop
      perform public.reverse_journal_entry(e, null, 'Edited');
    end loop;
    update public.expense_details set status = 'voided' where id = x.id;
  end loop;

  if jsonb_array_length(p_lines) = 1 then
    r := p_lines -> 0;
    out := array[private.post_expense_part(t.id, (r ->> 'entity')::uuid, (r ->> 'expense_account')::uuid, nullif(r ->> 'product', '')::uuid,
              nullif(trim(coalesce(p_vendor, '')), ''), p_owner_treatment, d.tax_label, nullif(trim(coalesce(p_notes, '')), ''), d.is_recurring, null, 1::smallint)];
  else
    select sum((l ->> 'amount_minor')::bigint) into total from jsonb_array_elements(p_lines) l;
    if total is distinct from abs(t.amount_minor) then
      raise exception 'The shares add up to %, but the expense is %', to_char(total / 100.0, 'FM999999990.00'), to_char(abs(t.amount_minor) / 100.0, 'FM999999990.00')
        using errcode = 'check_violation';
    end if;
    out := public.post_split_expense(t.id,
             (select jsonb_agg(l || jsonb_build_object('notes', nullif(trim(coalesce(p_notes, '')), ''))) from jsonb_array_elements(p_lines) l),
             nullif(trim(coalesce(p_vendor, '')), ''), p_owner_treatment);
  end if;

  if receipt is not null then
    update public.expense_details set receipt_document_id = receipt where id = any (out);
    insert into public.document_links (document_id, entity_id, target_kind, target_id)
    select receipt, x2.entity_id, 'expense_detail', x2.id from public.expense_details x2
     where x2.id = any (out) and exists (select 1 from public.documents doc where doc.id = receipt and doc.entity_id = x2.entity_id)
    on conflict (document_id, target_kind, target_id) do nothing;
  end if;
  return out;
end $$;
revoke all on function public.reshare_expense(uuid, jsonb, text, text, text, date, bigint, uuid, text) from public, anon;
grant execute on function public.reshare_expense(uuid, jsonb, text, text, text, date, bigint, uuid, text) to authenticated;
