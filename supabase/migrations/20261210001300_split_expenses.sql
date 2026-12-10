-- Split one receipt or transaction into several expense lines, each with its
-- own category and, if needed, its own business. Lines must add up exactly to
-- the transaction. A line for another business is a real expense of that
-- business: the usual payer rules apply per line (own account, owner paid
-- personally, or a related business paid, with linked intercompany entries).

alter table public.expense_details
  add column line_no smallint not null default 1 check (line_no > 0),
  -- Set only for split lines; null means the whole transaction.
  add column amount_minor bigint check (amount_minor is null or amount_minor > 0);

drop index public.expense_details_one_posted;
create unique index expense_details_one_posted on public.expense_details (source_transaction_id, line_no) where status = 'posted';

create or replace function private.post_expense_part(
  p_transaction uuid,
  p_entity uuid,
  p_expense_account uuid,
  p_product uuid default null,
  p_vendor text default null,
  p_owner_treatment text default null,
  p_tax_label text default null,
  p_notes text default null,
  p_is_recurring boolean default false,
  p_amount bigint default null,
  p_line smallint default 1
)
-- Security definer because expense_details is written only here; every access
-- is checked explicitly below.
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  t public.source_transactions;
  fa public.financial_accounts;
  amt bigint;
  refund boolean;
  memo text;
  entries uuid[] := '{}';
  grp uuid;
  funding uuid;
  payer_side uuid;
  paid_by text;
  detail uuid;
begin
  select * into t from public.source_transactions where id = p_transaction;
  if t.id is null or not public.can_access_financial_account(t.financial_account_id, 'accountant') then
    raise exception 'Transaction not found or not accessible' using errcode = 'no_data_found';
  end if;
  if t.removed_at is not null then
    raise exception 'This transaction was removed by its source' using errcode = 'check_violation';
  end if;
  if t.status = 'pending' then
    raise exception 'Pending transactions are posted once they settle' using errcode = 'check_violation';
  end if;
  if t.kind is not null and t.kind not in ('expense', 'refund') then
    raise exception 'This transaction is already marked as %', t.kind using errcode = 'check_violation';
  end if;
  if not public.has_entity_role(p_entity, 'accountant') then
    raise exception 'You cannot post to this entity' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.accounts where id = p_expense_account and entity_id = p_entity
                 and account_type = 'expense') then
    raise exception 'Choose an expense account of this entity' using errcode = 'check_violation';
  end if;
  if p_product is not null and not exists (select 1 from public.products where id = p_product and entity_id = p_entity) then
    raise exception 'The product belongs to a different entity' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.expense_details where source_transaction_id = t.id and status = 'posted' and line_no = p_line) then
    raise exception 'This transaction is already posted as an expense' using errcode = 'unique_violation';
  end if;

  select * into fa from public.financial_accounts where id = t.financial_account_id;
  refund := t.amount_minor > 0;
  amt := coalesce(p_amount, abs(t.amount_minor));
  if amt <= 0 then
    raise exception 'Each part must be more than zero' using errcode = 'check_violation';
  end if;
  memo := coalesce(nullif(p_vendor, ''), nullif(t.payee, ''), t.description);

  if fa.entity_id = p_entity then
    paid_by := 'entity_account';
    funding := fa.ledger_account_id;
  elsif fa.entity_id is null then
    paid_by := 'owner_personal';
    if p_owner_treatment is null then
      raise exception 'Choose whether the owner''s payment is a contribution or an amount due to the owner'
        using errcode = 'check_violation';
    end if;
    funding := private.account_by_subtype(p_entity,
                 case p_owner_treatment when 'contribution' then 'owner_contribution' else 'due_to_owner' end);
  else
    paid_by := 'other_entity';
    if not public.has_entity_role(fa.entity_id, 'accountant') then
      raise exception 'You cannot post to the paying entity' using errcode = 'insufficient_privilege';
    end if;
    grp := gen_random_uuid();
    funding := private.account_by_subtype(p_entity, 'intercompany_payable');
    payer_side := private.account_by_subtype(fa.entity_id, 'intercompany_receivable');
    if funding is null or payer_side is null then
      raise exception 'Both entities need intercompany accounts' using errcode = 'check_violation';
    end if;
  end if;

  if funding is null then
    raise exception 'No ledger account is set up for this payment' using errcode = 'check_violation';
  end if;

  -- The bearing entity's entry.
  if refund then
    entries := entries || private.post_two_line_entry(p_entity, t.transaction_date, 'Refund: ' || memo, 'expense', t.id,
                 funding, p_expense_account, amt, null, case when grp is null then null else fa.entity_id end, grp);
  else
    entries := entries || private.post_two_line_entry(p_entity, t.transaction_date, memo, 'expense', t.id,
                 p_expense_account, funding, amt, p_product, case when grp is null then null else fa.entity_id end, grp);
  end if;

  -- The paying entity's side of an intercompany payment.
  if grp is not null then
    if refund then
      entries := entries || private.post_two_line_entry(fa.entity_id, t.transaction_date, 'Refund for related entity: ' || memo,
                   'intercompany', t.id, fa.ledger_account_id, payer_side, amt, null, p_entity, grp);
    else
      entries := entries || private.post_two_line_entry(fa.entity_id, t.transaction_date, 'Paid for related entity: ' || memo,
                   'intercompany', t.id, payer_side, fa.ledger_account_id, amt, null, p_entity, grp);
    end if;
  end if;

  insert into public.expense_details (source_transaction_id, entity_id, expense_account_id, product_id, vendor, paid_by,
                                      owner_treatment, tax_label, is_recurring, notes, journal_entry_ids, line_no, amount_minor)
  values (t.id, p_entity, p_expense_account, p_product, nullif(p_vendor, ''), paid_by,
          case when paid_by = 'owner_personal' then p_owner_treatment end, p_tax_label, p_is_recurring, p_notes, entries,
          p_line, case when p_amount is null then null else amt end)
  returning id into detail;

  update public.source_transactions
     set kind = case when refund then 'refund' else 'expense' end, review_status = 'reviewed'
   where id = t.id;
  return detail;
end $$;


create or replace function public.post_expense(
  p_transaction uuid, p_entity uuid, p_expense_account uuid, p_product uuid default null, p_vendor text default null,
  p_owner_treatment text default null, p_tax_label text default null, p_notes text default null, p_is_recurring boolean default false
)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.expense_details where source_transaction_id = p_transaction and status = 'posted') then
    raise exception 'This transaction is already posted as an expense' using errcode = 'unique_violation';
  end if;
  return private.post_expense_part(p_transaction, p_entity, p_expense_account, p_product, p_vendor, p_owner_treatment,
                                   p_tax_label, p_notes, p_is_recurring, null, 1::smallint);
end $$;

-- p_lines: [{"entity": uuid, "expense_account": uuid, "amount_minor": "1234", "product": uuid|null, "notes": text|null}]
create or replace function public.post_split_expense(
  p_transaction uuid, p_lines jsonb, p_vendor text default null, p_owner_treatment text default null
)
returns uuid[] language plpgsql security definer set search_path = '' as $$
declare
  t public.source_transactions;
  total bigint;
  r jsonb;
  i smallint := 0;
  out uuid[] := '{}';
begin
  select * into t from public.source_transactions where id = p_transaction;
  if t.id is null or not public.can_access_financial_account(t.financial_account_id, 'accountant') then
    raise exception 'Transaction not found or not accessible' using errcode = 'no_data_found';
  end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) < 2 then
    raise exception 'A split needs at least two lines' using errcode = 'check_violation';
  end if;
  select sum((x ->> 'amount_minor')::bigint) into total from jsonb_array_elements(p_lines) x;
  if total is distinct from abs(t.amount_minor) then
    raise exception 'The lines add up to %, but the transaction is %', total, abs(t.amount_minor) using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.expense_details where source_transaction_id = t.id and status = 'posted') then
    raise exception 'This transaction is already posted as an expense' using errcode = 'unique_violation';
  end if;
  for r in select * from jsonb_array_elements(p_lines) loop
    i := i + 1;
    out := out || private.post_expense_part(t.id, (r ->> 'entity')::uuid, (r ->> 'expense_account')::uuid,
                    nullif(r ->> 'product', '')::uuid, p_vendor, p_owner_treatment, null, r ->> 'notes', false,
                    (r ->> 'amount_minor')::bigint, i);
  end loop;
  return out;
end $$;

-- One-step manual expense split across lines.
create or replace function public.record_split_expense(
  p_account uuid, p_date date, p_description text, p_lines jsonb, p_vendor text default null, p_owner_treatment text default null
)
returns uuid[] language plpgsql set search_path = '' as $$
declare
  t uuid;
  occ int;
  fpr text;
  total bigint;
begin
  select sum((x ->> 'amount_minor')::bigint) into total from jsonb_array_elements(p_lines) x;
  if total is null or total <= 0 then
    raise exception 'Enter the amounts spent as positive numbers' using errcode = 'check_violation';
  end if;
  if not public.can_access_financial_account(p_account, 'accountant') then
    raise exception 'Financial account not found or not accessible' using errcode = 'insufficient_privilege';
  end if;
  fpr := public.transaction_fingerprint(p_date, -total, p_description);
  select coalesce(max(occurrence), 0) + 1 into occ from public.source_transactions
   where financial_account_id = p_account and fingerprint = fpr;
  insert into public.source_transactions (financial_account_id, source, transaction_date, amount_minor, description,
                                          payee, fingerprint, occurrence, review_status)
  values (p_account, 'manual', p_date, -total, coalesce(p_description, ''), p_vendor, fpr, occ, 'reviewed')
  returning id into t;
  return public.post_split_expense(t, p_lines, p_vendor, p_owner_treatment);
end $$;

-- Voiding any line of a split voids the whole transaction, so it can be categorized again.
create or replace function public.void_expense(p_detail uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  src uuid;
  d public.expense_details;
  e uuid;
begin
  select source_transaction_id into src from public.expense_details where id = p_detail and status = 'posted';
  if src is null then
    raise exception 'Posted expense not found or not accessible' using errcode = 'no_data_found';
  end if;
  if exists (
       select 1 from public.expense_details x join public.journal_entries j on j.id = any (x.journal_entry_ids)
        where x.source_transaction_id = src and x.status = 'posted' and not public.has_entity_role(j.entity_id, 'accountant')) then
    raise exception 'Posted expense not found or not accessible' using errcode = 'no_data_found';
  end if;
  for d in select * from public.expense_details where source_transaction_id = src and status = 'posted' loop
    foreach e in array d.journal_entry_ids loop
      perform public.reverse_journal_entry(e, null, 'Void: ' || coalesce(p_reason, 'recategorized'));
    end loop;
    update public.expense_details set status = 'voided' where id = d.id;
  end loop;
  update public.source_transactions set kind = null, review_status = 'unreviewed' where id = src;
end $$;

revoke all on function private.post_expense_part(uuid, uuid, uuid, uuid, text, text, text, text, boolean, bigint, smallint) from public, anon, authenticated;
revoke all on function public.post_split_expense(uuid, jsonb, text, text) from public, anon;
revoke all on function public.record_split_expense(uuid, date, text, jsonb, text, text) from public, anon;
grant execute on function public.post_split_expense(uuid, jsonb, text, text) to authenticated;
grant execute on function public.record_split_expense(uuid, date, text, jsonb, text, text) to authenticated;
