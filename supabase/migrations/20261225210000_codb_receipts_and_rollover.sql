-- CODB (Patrick 2026-12-25): bills keep their files, and a payment made when its
-- month already has a bill counts for the next month.
--
-- Why files went missing: a receipt is filed under one business. When expenses moved
-- to a single business (20261215100000) some kept a receipt filed under another one,
-- and editing such a CODB bill (as the OpenAI/Anthropic amount correction did) only
-- carried over a receipt filed under the bill's own business, so it was dropped. The
-- files were never deleted. Now the receipt moves to the bill's business with it.

-- A document's versions and links follow it to another business.
alter table public.document_versions drop constraint document_versions_entity_id_document_id_fkey;
alter table public.document_versions add constraint document_versions_entity_id_document_id_fkey
  foreign key (entity_id, document_id) references public.documents (entity_id, id) on update cascade on delete restrict;
alter table public.document_links drop constraint document_links_entity_id_document_id_fkey;
alter table public.document_links add constraint document_links_entity_id_document_id_fkey
  foreign key (entity_id, document_id) references public.documents (entity_id, id) on update cascade on delete cascade;

-- Puts a stored receipt on an expense, moving it to the expense's business unless
-- another business's expense still uses it (then both point to the one file).
create function private.carry_receipt(p_detail uuid, p_document uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  ent uuid;
begin
  select entity_id into ent from public.expense_details where id = p_detail;
  update public.documents d set entity_id = ent
   where d.id = p_document and d.entity_id <> ent
     and not exists (select 1 from public.expense_details x where x.receipt_document_id = d.id and x.status = 'posted'
                       and x.id <> p_detail and x.entity_id <> ent);
  update public.expense_details set receipt_document_id = p_document where id = p_detail;
  update public.documents set category = 'receipt' where id = p_document and category <> 'receipt';
  insert into public.document_links (document_id, entity_id, target_kind, target_id)
  select d.id, d.entity_id, 'expense_detail', p_detail from public.documents d where d.id = p_document and d.entity_id = ent
  on conflict (document_id, target_kind, target_id) do nothing;
end
$$;
revoke all on function private.carry_receipt(uuid, uuid) from public, anon, authenticated;

create or replace function public.update_shared_bill_payment(
  p_payment uuid, p_date date, p_amount_minor bigint, p_account uuid, p_owner_treatment text default null,
  p_period date default null, p_entity uuid default null
)
-- Security definer only to mark the old payment replaced; every step checks the caller (auth.uid()).
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  old public.shared_bill_payments;
  t public.source_transactions;
  covers date;
  due date;
  doc uuid;
  fresh uuid;
  was uuid;
  d record;
begin
  select * into old from public.shared_bill_payments where id = p_payment and voided_at is null;
  if old.id is null or not public.can_manage_shared_bill(old.bill_id) then
    raise exception 'Payment not found or not accessible' using errcode = 'no_data_found';
  end if;
  select * into t from public.source_transactions where id = old.source_transaction_id;
  covers := date_trunc('month', coalesce(p_period, old.period_month))::date;
  select entity_id into was from public.expense_details
   where source_transaction_id = old.source_transaction_id and status = 'posted' order by line_no limit 1;
  -- A bank-file row stays as the bank shows it: only its month changes.
  if t.source <> 'manual' and p_date = old.paid_on and p_amount_minor = old.amount_minor
     and p_account = t.financial_account_id and coalesce(p_entity, was) = was then
    update public.shared_bill_payments set period_month = covers where id = old.id;
    return old.id;
  end if;
  -- The attached bill, to carry over whichever business it is filed under.
  select x.receipt_document_id into doc from public.expense_details x
   where x.source_transaction_id = old.source_transaction_id and x.status = 'posted' and x.receipt_document_id is not null
   order by x.line_no limit 1;
  -- Editing is not a new payment, so the next due date stays where it was.
  select next_due_date into due from public.shared_bills where id = old.bill_id;

  perform public.void_shared_bill_payment(old.id);
  fresh := public.pay_shared_bill(old.bill_id, p_date, p_amount_minor, p_account, p_owner_treatment, covers, coalesce(p_entity, was));
  update public.shared_bills set next_due_date = due where id = old.bill_id;
  update public.shared_bill_payments set replaced_by = fresh where id = old.id;

  if doc is not null then
    for d in select x.id from public.expense_details x join public.shared_bill_payments p on p.source_transaction_id = x.source_transaction_id
              where p.id = fresh and x.status = 'posted' loop
      perform private.carry_receipt(d.id, doc);
    end loop;
  end if;
  return fresh;
end $$;
revoke all on function public.update_shared_bill_payment(uuid, date, bigint, uuid, text, date, uuid) from public, anon;
grant execute on function public.update_shared_bill_payment(uuid, date, bigint, uuid, text, date, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- The month a payment covers: the month it was paid, or for a monthly bill whose
-- month already has one, the month after (if that one is free).
-- ---------------------------------------------------------------------------
create function private.open_bill_month(p_bill uuid, p_paid date)
returns date
language sql stable security definer
set search_path = ''
as $$
  with m as (select date_trunc('month', p_paid)::date as this, (date_trunc('month', p_paid) + interval '1 month')::date as next),
       taken as (select p.period_month from public.shared_bill_payments p where p.bill_id = p_bill and p.voided_at is null)
  select case when (select billing_frequency from public.shared_bills where id = p_bill) = 'monthly'
                   and m.this in (select period_month from taken) and m.next not in (select period_month from taken)
              then m.next else m.this end
    from m
$$;
revoke all on function private.open_bill_month(uuid, date) from public, anon, authenticated;

-- What an item's bills are recognized by, in lower-case letters and digits.
create function private.bill_pattern(p_name text, p_vendor text)
returns text
language sql immutable
set search_path = ''
as $$
  select case when concat_ws(' ', p_name, p_vendor) ~* 'open\s*ai|chat\s*gpt' then 'openai|chatgpt'
              when concat_ws(' ', p_name, p_vendor) ~* 'anthropic|claude' then 'anthropic|claude'
              else nullif(regexp_replace(lower(p_vendor), '[^a-z0-9]', '', 'g'), '') end
$$;
create function private.document_words(p_document uuid)
returns text
language sql stable security definer
set search_path = ''
as $$
  select regexp_replace(lower(concat_ws(' ', d.title, (select string_agg(v.file_name, ' ') from public.document_versions v where v.document_id = d.id))),
                        '[^a-z0-9]', '', 'g')
    from public.documents d where d.id = p_document
$$;
revoke all on function private.bill_pattern(text, text), private.document_words(uuid) from public, anon, authenticated;

-- As before, but the month offered is the one the payment would cover, and only a
-- payment of the same amount within 3 days counts as the same bill logged twice.
create or replace function public.codb_expense_matches()
returns table (detail_id uuid, bill_id uuid, bill_name text, period_month date, paid_on date, amount_minor bigint,
               label text, entity_id uuid, has_receipt boolean, month_has_bill boolean,
               same_amount_payment uuid, same_amount_has_bill boolean)
language sql stable security definer
set search_path = ''
as $$
  with bill as (
    select b.*, private.bill_pattern(b.name, b.vendor) as pattern
      from public.shared_bills b
     where b.status <> 'ended' and public.can_manage_shared_bill(b.id)
  ), spent as (
    select d.id, d.entity_id, d.receipt_document_id, t.transaction_date, abs(t.amount_minor) as amount,
           coalesce(nullif(d.vendor, ''), nullif(t.payee, ''), t.description) as label,
           concat(regexp_replace(lower(concat_ws(' ', d.vendor, t.payee, t.description)), '[^a-z0-9]', '', 'g'), ' ',
                  private.document_words(d.receipt_document_id)) as words
      from public.expense_details d
      join public.source_transactions t on t.id = d.source_transaction_id
     where d.status = 'posted' and t.amount_minor < 0 and public.has_entity_role(d.entity_id, 'accountant')
       and not exists (select 1 from public.shared_bill_payments p where p.source_transaction_id = t.id)
       and not exists (select 1 from public.expense_details x where x.source_transaction_id = t.id and x.status = 'posted' and x.id <> d.id)
       and not exists (select 1 from public.trip_days x where x.expense_detail_id = d.id)
       and not exists (select 1 from public.trip_items x where x.expense_detail_id = d.id)
  )
  select distinct on (s.transaction_date, s.id)
         s.id, b.id, b.name, covers.month, s.transaction_date, s.amount, s.label, s.entity_id,
         s.receipt_document_id is not null,
         exists (select 1 from public.shared_bill_payments p where p.bill_id = b.id and p.voided_at is null and p.period_month = covers.month),
         same.payment_id, coalesce(same.has_bill, false)
    from spent s
    join bill b on length(b.pattern) >= 4 and s.words ~ b.pattern
    left join lateral (
      select p.payment_id, p.has_bill, p.period_month from public.shared_bill_payment_status p
       where p.bill_id = b.id and p.voided_at is null and p.amount_minor = s.amount
         and abs(p.paid_on - s.transaction_date) <= 3
       order by p.has_bill, abs(p.paid_on - s.transaction_date), p.payment_id limit 1) same on true
    cross join lateral (select coalesce(same.period_month, private.open_bill_month(b.id, s.transaction_date)) as month) covers
   order by s.transaction_date, s.id, b.created_at, b.id
$$;

-- ---------------------------------------------------------------------------
-- Files already stored that could be a bill's copy: not on any current expense.
-- ---------------------------------------------------------------------------
create function public.stored_receipts_for_bill(p_payment uuid)
returns table (document_id uuid, title text, file_name text, document_date date, likely boolean)
language sql stable security definer
set search_path = ''
as $$
  select d.id, d.title, v.file_name, coalesce(d.document_date, d.created_at::date),
         coalesce(private.document_words(d.id) ~ private.bill_pattern(b.name, b.vendor), false)
    from public.shared_bill_payments p
    join public.shared_bills b on b.id = p.bill_id
    join public.documents d on d.category in ('receipt', 'invoice') and d.archived_at is null
    join lateral (select x.file_name from public.document_versions x where x.document_id = d.id order by x.version_no desc limit 1) v on true
   where p.id = p_payment and public.can_manage_shared_bill(b.id) and public.has_entity_role(d.entity_id, 'accountant')
     and not exists (select 1 from public.expense_details e where e.receipt_document_id = d.id and e.status = 'posted')
   order by 5 desc, abs(coalesce(d.document_date, d.created_at::date) - p.paid_on), d.created_at desc
   limit 30
$$;
revoke all on function public.stored_receipts_for_bill(uuid) from public, anon;
grant execute on function public.stored_receipts_for_bill(uuid) to authenticated;

create function public.use_stored_receipt(p_payment uuid, p_document uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  p public.shared_bill_payments;
  d record;
begin
  select * into p from public.shared_bill_payments where id = p_payment and voided_at is null;
  if p.id is null or not public.can_manage_shared_bill(p.bill_id)
     or not exists (select 1 from public.documents x where x.id = p_document and public.has_entity_role(x.entity_id, 'accountant')) then
    raise exception 'Payment or file not found or not accessible' using errcode = 'no_data_found';
  end if;
  if exists (select 1 from public.expense_details x where x.receipt_document_id = p_document and x.status = 'posted') then
    raise exception 'This file is already on another expense' using errcode = 'check_violation';
  end if;
  for d in select id, entity_id from public.expense_details where source_transaction_id = p.source_transaction_id and status = 'posted' loop
    if not public.has_entity_role(d.entity_id, 'accountant') then
      raise exception 'Payment or file not found or not accessible' using errcode = 'no_data_found';
    end if;
    perform private.carry_receipt(d.id, p_document);
  end loop;
end
$$;
revoke all on function public.use_stored_receipt(uuid, uuid) from public, anon;
grant execute on function public.use_stored_receipt(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Put things right, acting as the portfolio owner.
-- ---------------------------------------------------------------------------
do $$
declare
  owner_id uuid;
  r record;
  doc uuid;
begin
  select user_id into owner_id from public.portfolio_owners order by user_id limit 1;
  if owner_id is null then
    return;
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  -- 1. Every CODB bill without its file gets back the last one it had before it was edited.
  for r in
    select p.id as payment_id, d.id as detail_id from public.shared_bill_payments p
      join public.expense_details d on d.source_transaction_id = p.source_transaction_id and d.status = 'posted'
     where p.voided_at is null and d.receipt_document_id is null
  loop
    with recursive history as (
      select p.id, p.source_transaction_id, 0 as back from public.shared_bill_payments p where p.id = r.payment_id
      union
      select p.id, p.source_transaction_id, h.back + 1 from public.shared_bill_payments p join history h on p.replaced_by = h.id where h.back < 50
    )
    select x.receipt_document_id into doc from history h
      join public.expense_details x on x.source_transaction_id = h.source_transaction_id and x.receipt_document_id is not null
      join public.documents dd on dd.id = x.receipt_document_id and dd.archived_at is null
     order by h.back, x.created_at desc limit 1;
    if doc is not null then
      perform private.carry_receipt(r.detail_id, doc);
    end if;
  end loop;

  -- 2. December 2026 already had its OpenAI or Anthropic bill: the later payment is
  --    January 2027's (Patrick: the Anthropic one paid on December 25).
  for r in
    select last.*, s.financial_account_id, s.owner_treatment, s.entity_id
      from public.shared_bills b
      cross join lateral (select p.* from public.shared_bill_payments p
                           where p.bill_id = b.id and p.voided_at is null and p.period_month = '2026-12-01'
                           order by p.paid_on desc, p.created_at desc, p.id limit 1) last
      join public.shared_bill_payment_status s on s.payment_id = last.id
     where b.billing_frequency = 'monthly' and private.bill_pattern(b.name, b.vendor) in ('openai|chatgpt', 'anthropic|claude')
       and not exists (select 1 from public.shared_bill_payments p where p.bill_id = b.id and p.voided_at is null and p.period_month = '2027-01-01')
       and (exists (select 1 from public.shared_bill_payments p where p.bill_id = b.id and p.voided_at is null
                       and p.period_month = '2026-12-01' and p.id <> last.id
                       and (last.paid_on - p.paid_on > 3
                            or (last.paid_on = '2026-12-25' and private.bill_pattern(b.name, b.vendor) = 'anthropic|claude')))
            or (last.paid_on = '2026-12-25'
                and exists (select 1 from public.codb_expense_matches() m where m.bill_id = b.id and m.same_amount_payment is null
                              and m.paid_on between '2026-12-01' and '2026-12-21')))
  loop
    begin
      perform public.update_shared_bill_payment(r.id, r.paid_on, r.amount_minor, r.financial_account_id, r.owner_treatment, '2027-01-01', r.entity_id);
    exception when others then
      raise warning 'A December payment could not be moved to January: %', sqlerrm;
    end;
  end loop;

  -- 3. OpenAI and Anthropic expenses still outside CODB, into the month each one covers.
  for r in
    select m.* from public.codb_expense_matches() m join public.shared_bills b on b.id = m.bill_id
     where private.bill_pattern(b.name, b.vendor) in ('openai|chatgpt', 'anthropic|claude') and m.same_amount_payment is null
     order by m.paid_on, m.detail_id
  loop
    doc := null;
    continue when exists (select 1 from public.shared_bill_payments p where p.bill_id = r.bill_id and p.voided_at is null
                             and (p.period_month = private.open_bill_month(r.bill_id, r.paid_on)
                                  or (p.amount_minor = r.amount_minor and abs(p.paid_on - r.paid_on) <= 3)));
    begin
      perform public.use_expense_as_bill(r.detail_id, r.bill_id, private.open_bill_month(r.bill_id, r.paid_on));
    exception when others then
      raise warning 'An expense could not be moved to its CODB item: %', sqlerrm;
    end;
  end loop;

  -- 4. OpenAI and Anthropic bills still without a file: a stored one that names the
  --    company, isn't on another expense, and is dated within a week of the payment.
  for r in
    select p.id from public.shared_bill_payments p join public.shared_bills b on b.id = p.bill_id
      join public.shared_bill_payment_status s on s.payment_id = p.id
     where p.voided_at is null and not s.has_bill and private.bill_pattern(b.name, b.vendor) in ('openai|chatgpt', 'anthropic|claude')
     order by p.paid_on, p.id
  loop
    select f.document_id into doc from public.stored_receipts_for_bill(r.id) f, public.shared_bill_payments p
     where p.id = r.id and f.likely and abs(f.document_date - p.paid_on) <= 7
     order by abs(f.document_date - p.paid_on), f.document_id limit 1;
    if doc is not null then
      perform public.use_stored_receipt(r.id, doc);
    end if;
  end loop;
  perform set_config('request.jwt.claims', '', true);
end
$$;
