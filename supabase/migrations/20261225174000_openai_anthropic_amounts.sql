-- OpenAI is $20 a month and Anthropic is $200 a month (Patrick 2026-12-25); the two
-- were recorded the wrong way round. Corrects the usual amount on their CODB items
-- and Subscriptions, and every logged payment that carries the other one's amount.
-- Logged payments are reversed and recorded again, as for any edit in the app, so
-- the date, account, business and attached bill stay.
--
-- Only exact swaps are touched ($200.00 on OpenAI, $20.00 on Anthropic). Left alone
-- and counted in the notice: other amounts, bank-file rows, split receipts, and
-- payments whose attached bill names the other company (there the item may be what
-- is wrong, not the amount). Running this again changes nothing.
do $$
declare
  owner_id uuid;
  r record;
  n int;
  items int := 0;
  subs int := 0;
  payments int := 0;
  expenses int := 0;
  skipped int := 0;
  other_amounts int := 0;
begin
  select user_id into owner_id from public.portfolio_owners order by user_id limit 1;
  if owner_id is null then
    return;
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  create temporary table ai_vendor (ours text, theirs text, wrong bigint, correct bigint) on commit drop;
  insert into ai_vendor values
    ('open\s*ai|chat\s*gpt', 'anthropic|claude', 20000, 2000),
    ('anthropic|claude', 'open\s*ai|chat\s*gpt', 2000, 20000);

  -- Usual amounts.
  update public.shared_bills b set typical_amount_minor = v.correct
    from ai_vendor v
   where concat_ws(' ', b.name, b.vendor) ~* v.ours and concat_ws(' ', b.name, b.vendor) !~* v.theirs
     and b.billing_frequency = 'monthly' and b.typical_amount_minor = v.wrong;
  get diagnostics items = row_count;
  update public.subscriptions s set amount_minor = v.correct
    from ai_vendor v
   where concat_ws(' ', s.vendor, s.service) ~* v.ours and concat_ws(' ', s.vendor, s.service) !~* v.theirs
     and s.billing_frequency = 'monthly' and s.amount_minor = v.wrong;
  get diagnostics subs = row_count;

  -- Logged CODB payments.
  for r in
    select p.id, p.paid_on, p.period_month, p.amount_minor, v.wrong, v.correct, v.theirs,
           s.financial_account_id, s.owner_treatment, s.entity_id, s.bill_document_id
      from public.shared_bill_payments p
      join public.shared_bills b on b.id = p.bill_id
      join public.shared_bill_payment_status s on s.payment_id = p.id
      join ai_vendor v on concat_ws(' ', b.name, b.vendor) ~* v.ours and concat_ws(' ', b.name, b.vendor) !~* v.theirs
     where p.voided_at is null and p.replaced_by is null and p.amount_minor <> v.correct
     order by p.period_month, p.id
  loop
    if r.amount_minor <> r.wrong then
      other_amounts := other_amounts + 1;
    elsif exists (select 1 from public.documents doc left join public.document_versions dv on dv.document_id = doc.id
                   where doc.id = r.bill_document_id and concat_ws(' ', doc.title, dv.file_name) ~* r.theirs) then
      skipped := skipped + 1;
    else
      begin
        perform public.update_shared_bill_payment(r.id, r.paid_on, r.correct, r.financial_account_id, r.owner_treatment,
                                                  r.period_month, r.entity_id);
        payments := payments + 1;
      exception when others then
        -- That one payment stays as it was.
        skipped := skipped + 1;
      end;
    end if;
  end loop;

  -- The same bills logged as ordinary expenses under AI tools.
  for r in
    select d.*, v.wrong, v.correct, v.theirs, t.source, abs(t.amount_minor) as paid
      from public.expense_details d
      join public.source_transactions t on t.id = d.source_transaction_id
      join public.accounts a on a.id = d.expense_account_id and a.code = '7430'
      join ai_vendor v on concat_ws(' ', d.vendor, t.payee, t.description) ~* v.ours
                      and concat_ws(' ', d.vendor, t.payee, t.description) !~* v.theirs
     where d.status = 'posted' and abs(t.amount_minor) <> v.correct
       and not exists (select 1 from public.shared_bill_payments p where p.source_transaction_id = t.id)
     order by d.created_at, d.id
  loop
    select count(*) into n from public.expense_details x where x.source_transaction_id = r.source_transaction_id and x.status = 'posted';
    if r.paid <> r.wrong then
      other_amounts := other_amounts + 1;
    elsif r.source <> 'manual' or n > 1
       or exists (select 1 from public.documents doc left join public.document_versions dv on dv.document_id = doc.id
                   where doc.id = r.receipt_document_id and concat_ws(' ', doc.title, dv.file_name) ~* r.theirs) then
      skipped := skipped + 1;
    else
      begin
        perform public.edit_expense(r.id, r.entity_id, r.expense_account_id, r.product_id, r.vendor, r.owner_treatment, r.notes,
                                    null, r.correct);
        expenses := expenses + 1;
      exception when others then
        skipped := skipped + 1;
      end;
    end if;
  end loop;

  raise notice 'OpenAI/Anthropic amounts: % CODB item(s), % subscription(s), % CODB payment(s), % expense(s) corrected; % swapped payment(s) left for review, % with some other amount',
    items, subs, payments, expenses, skipped, other_amounts;
  perform set_config('request.jwt.claims', '', true);
end
$$;
