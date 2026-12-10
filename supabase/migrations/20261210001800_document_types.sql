-- Specific document types (Patrick 2026-12-10): Articles of Organization or
-- Incorporation, operating agreement, EIN letter and the other basics of setting
-- up a business. The type also checks off the matching setup step.

alter table public.documents add column doc_type text check (doc_type is null or doc_type ~ '^[a-z_]{2,40}$');
grant update (doc_type) on public.documents to authenticated;

drop view public.document_list;
create view public.document_list with (security_invoker = true) as
select d.*, v.id as current_version_id, v.version_no, v.file_name, v.mime_type, v.size_bytes, v.uploaded_at,
       (select count(*) from public.document_versions x where x.document_id = d.id) as version_count
  from public.documents d
  left join lateral (
    select * from public.document_versions dv where dv.document_id = d.id order by dv.version_no desc limit 1
  ) v on true;
grant select on public.document_list to authenticated;

drop function public.create_document(uuid, text, text, boolean, date, date, text);
create function public.create_document(
  p_entity uuid, p_title text, p_category text default 'other', p_sensitive boolean default false,
  p_document_date date default null, p_expires_on date default null, p_notes text default null,
  p_doc_type text default null
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  new_id uuid;
begin
  if not public.has_entity_role(p_entity, case when p_sensitive then 'accountant' else 'employee' end::public.membership_role) then
    raise exception 'You cannot add documents to this business' using errcode = 'insufficient_privilege';
  end if;
  insert into public.documents (entity_id, title, category, sensitive, document_date, expires_on, notes, doc_type, created_by)
  values (p_entity, trim(p_title), p_category, p_sensitive, p_document_date, p_expires_on, p_notes, nullif(p_doc_type, ''), auth.uid())
  returning id into new_id;
  return new_id;
end
$$;
revoke all on function public.create_document(uuid, text, text, boolean, date, date, text, text) from public, anon;
grant execute on function public.create_document(uuid, text, text, boolean, date, date, text, text) to authenticated;

-- A document of the right type is the evidence for its setup step.
create or replace function private.readiness_from_document()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  d public.documents;
  step text;
begin
  if new.version_no <> 1 then
    return new;
  end if;
  select * into d from public.documents where id = new.document_id;
  step := case
    when d.category = 'operating_agreement' or d.doc_type = 'operating_agreement' then 'operating_agreement'
    when d.doc_type = 'ein_letter' then 'ein'
    when d.doc_type = 'registered_agent' then 'registered_agent'
    when d.doc_type = 'business_license' then 'licenses_permits'
    when d.doc_type = 'insurance_policy' then 'insurance'
    when d.doc_type = 'duns' then 'duns'
    when d.doc_type in ('state_tax_registration', 'sales_tax_permit') then 'state_tax_registration'
  end;
  if step is not null then
    perform private.complete_readiness(new.entity_id, step);
  end if;
  return new;
end
$$;
