-- Legal status (Patrick 2026-12-12): "Formation filed" is no longer an option.
-- Once the articles (or the state's certificate of formation) are logged as a
-- document, the business is Formed automatically.

-- Formed no longer demands entity type and state up front: logging the articles
-- must be able to mark a business Formed even before those are filled in.
alter table public.legal_entities drop constraint formed_entities_have_formation_details;

-- Marks a business Formed from its articles. Fills the entity type from the kind
-- of articles and the formation date from the document's date when they are blank.
-- Leaves Formed and Dissolved businesses alone.
create function private.formed_from_articles(p_entity uuid, p_doc_type text, p_doc_date date)
returns void
language sql security definer
set search_path = ''
as $$
  update public.legal_entities e
     set formation_status = 'formed',
         entity_type_id = coalesce(e.entity_type_id, (
           select t.id from public.entity_types t
            where t.is_system and t.code = case p_doc_type
              when 'articles_of_organization' then 'llc'
              when 'articles_of_incorporation' then 'corporation' end)),
         formation_date = coalesce(e.formation_date, p_doc_date)
   where e.id = p_entity and e.formation_status in ('not_formed', 'in_formation');
$$;
revoke all on function private.formed_from_articles(uuid, text, date) from public, anon, authenticated;

create function private.is_articles(p_doc_type text)
returns boolean
language sql immutable
set search_path = ''
as $$ select coalesce(p_doc_type in ('articles_of_organization', 'articles_of_incorporation', 'certificate_of_formation'), false) $$;

-- A file uploaded to an articles document.
create function private.formed_from_document_version()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  d public.documents;
begin
  select * into d from public.documents where id = new.document_id;
  if private.is_articles(d.doc_type) and d.archived_at is null then
    perform private.formed_from_articles(d.entity_id, d.doc_type, d.document_date);
  end if;
  return new;
end
$$;
create trigger document_versions_formed after insert on public.document_versions
  for each row execute function private.formed_from_document_version();

-- A document that already has a file is later marked as the articles.
create function private.formed_from_document_type()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if private.is_articles(new.doc_type) and new.archived_at is null
     and exists (select 1 from public.document_versions v where v.document_id = new.id) then
    perform private.formed_from_articles(new.entity_id, new.doc_type, new.document_date);
  end if;
  return new;
end
$$;
create trigger documents_formed after update of doc_type, archived_at on public.documents
  for each row when (new.doc_type is distinct from old.doc_type or new.archived_at is distinct from old.archived_at)
  execute function private.formed_from_document_type();

-- Existing businesses: any with articles already logged become Formed.
select private.formed_from_articles(d.entity_id, d.doc_type, d.document_date)
  from public.documents d
 where private.is_articles(d.doc_type) and d.archived_at is null
   and exists (select 1 from public.document_versions v where v.document_id = d.id);

-- Anything still "Formation filed" has no articles yet, so it is not formed yet.
update public.legal_entities set formation_status = 'not_formed' where formation_status = 'in_formation';

alter table public.legal_entities
  add constraint no_formation_filed check (formation_status <> 'in_formation');
