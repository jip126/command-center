-- Patrick 2026-12-12: editing or removing an expense (a CODB bill, a trip cost,
-- a voided expense) reverses its entries rather than erasing them, so the books
-- keep an audit trail. The expense list should still read cleanly: expose
-- whether a line was voided, so the app can hide each voided line and its
-- reversal (they cancel out) unless asked to show them. Column appended at the
-- end so dependent views are unaffected.
create or replace view public.expense_register with (security_invoker = true) as
select l.entity_id, l.entry_id, l.entry_date, l.account_id, l.account_code, l.account_name, l.subtype,
       l.product_id, l.counterparty_entity_id,
       (l.debit_minor - l.credit_minor)::bigint as amount_minor, l.currency,
       l.entry_memo as memo, l.source_type,
       d.id as expense_detail_id, d.vendor, d.paid_by, d.owner_treatment, d.tax_label, d.receipt_document_id,
       d.source_transaction_id,
       coalesce(d.status = 'voided', false) or l.source_type = 'reversal' as is_voided
  from public.ledger_lines l
  left join public.expense_details d on l.entry_id = any (d.journal_entry_ids)
 where l.account_type = 'expense';
