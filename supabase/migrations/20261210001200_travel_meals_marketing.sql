-- More expense categories: travel, meals, and marketing / getting the word out.
-- Names are descriptive only; tax treatment (for example limits on meals and
-- gifts) is left to the CPA.

insert into public.account_subtypes (code, account_type, name, is_transfer_account) values
  ('travel', 'expense', 'Travel', false),
  ('meals', 'expense', 'Meals', false),
  ('marketing', 'expense', 'Advertising and marketing', false),
  ('meetings', 'expense', 'Meetings', false)
on conflict (code) do nothing;

insert into public.chart_template_accounts (template_code, code, name, subtype) values
  ('small_business', '7000', 'Travel: airfare', 'travel'),
  ('small_business', '7010', 'Travel: lodging', 'travel'),
  ('small_business', '7020', 'Travel: taxis, rideshare and transit', 'travel'),
  ('small_business', '7030', 'Travel: rental cars, fuel and parking', 'travel'),
  ('small_business', '7040', 'Travel: mileage in a personal vehicle', 'travel'),
  ('small_business', '7050', 'Travel: other', 'travel'),
  ('small_business', '7100', 'Meals: with the team', 'meals'),
  ('small_business', '7110', 'Meals: with customers or partners', 'meals'),
  ('small_business', '7120', 'Meals: while traveling', 'meals'),
  ('small_business', '7200', 'Marketing: online advertising', 'marketing'),
  ('small_business', '7210', 'Marketing: events, trade shows and conferences', 'marketing'),
  ('small_business', '7220', 'Marketing: promotional materials and merchandise', 'marketing'),
  ('small_business', '7230', 'Marketing: sponsorships, influencers and services', 'marketing'),
  ('small_business', '7300', 'Meetings: team meetings and get-togethers', 'meetings'),
  ('small_business', '7310', 'Meetings: customer meetings and demos', 'meetings')
on conflict (template_code, code) do nothing;

update public.chart_template_accounts set name = 'Marketing: other advertising', subtype = 'marketing'
 where template_code = 'small_business' and code = '6800';

-- Existing businesses get the new categories too.
insert into public.accounts (entity_id, code, name, account_type, subtype, currency)
select e.id, t.code, t.name, 'expense', t.subtype, e.base_currency
  from public.legal_entities e
  cross join public.chart_template_accounts t
 where t.template_code = 'small_business' and t.code between '7000' and '7999'
   and not exists (select 1 from public.accounts a where a.entity_id = e.id and a.code = t.code);

-- Rename only the untouched starter account, not one the user renamed.
update public.accounts set name = 'Marketing: other advertising', subtype = 'marketing'
 where code = '6800' and name = 'Advertising' and subtype = 'operating_expense';
