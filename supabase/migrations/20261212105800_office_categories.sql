-- Office categories (Patrick 2026-12-12): office or operating equipment, and
-- office consumables. One-off purchases, not recurring CODB bills, so they sit
-- at 7500 (outside CODB's 7400-7499). Every business gets them, new and existing.

insert into public.account_subtypes (code, account_type, name, is_transfer_account) values
  ('office', 'expense', 'Office equipment and supplies', false)
on conflict (code) do nothing;

insert into public.chart_template_accounts (template_code, code, name, subtype) values
  ('small_business', '7500', 'Office: equipment and operating equipment', 'office'),
  ('small_business', '7510', 'Office: consumables and supplies', 'office')
on conflict (template_code, code) do nothing;

insert into public.accounts (entity_id, code, name, account_type, subtype, currency)
select e.id, t.code, t.name, 'expense', t.subtype, e.base_currency
  from public.legal_entities e
  cross join public.chart_template_accounts t
 where t.template_code = 'small_business' and t.code in ('7500', '7510')
   and not exists (select 1 from public.accounts a where a.entity_id = e.id and a.code = t.code);
