-- Receipts: a stored document attached to an expense.
alter table public.expense_details
  add constraint expense_details_receipt_fk foreign key (receipt_document_id) references public.documents (id);

create or replace function public.attach_receipt(p_detail uuid, p_document uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  ent uuid;
begin
  select entity_id into ent from public.expense_details where id = p_detail;
  if ent is null or not public.has_entity_role(ent, 'accountant') then
    raise exception 'Expense not found or not accessible' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.documents d where d.id = p_document and d.entity_id = ent)
     or not public.can_write_document(p_document) then
    raise exception 'The receipt must be a document of the same business' using errcode = 'check_violation';
  end if;
  update public.expense_details set receipt_document_id = p_document where id = p_detail;
  insert into public.document_links (document_id, entity_id, target_kind, target_id)
  values (p_document, ent, 'expense_detail', p_detail)
  on conflict (document_id, target_kind, target_id) do nothing;
end
$$;
revoke all on function public.attach_receipt(uuid, uuid) from public, anon;
grant execute on function public.attach_receipt(uuid, uuid) to authenticated;
