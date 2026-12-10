-- Patrick is the sole owner of every business, so ownership is recorded automatically:
-- each new business starts owned 100% by the person who created it. The append-only
-- ownership history is unchanged, so a holding company or a successor can still be
-- added later without recreating anything.

-- The person party that represents a user, created on first use.
create or replace function private.person_party_for(p_user uuid)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  pid uuid;
  label text;
begin
  select id into pid from public.parties
   where kind = 'person' and user_id = p_user
   order by created_at limit 1;
  if pid is null then
    select coalesce(nullif(split_part(email, '@', 1), ''), 'Owner') into label from auth.users where id = p_user;
    insert into public.parties (kind, display_name, user_id, created_by)
    values ('person', coalesce(label, 'Owner'), p_user, p_user)
    returning id into pid;
  end if;
  return pid;
end
$$;
revoke all on function private.person_party_for(uuid) from public, anon, authenticated;

create or replace function public.create_legal_entity(
  p_legal_name text,
  p_stage public.business_stage default 'idea',
  p_formation_status public.formation_status default 'not_formed',
  p_entity_type_code text default null,
  p_formation_jurisdiction text default null,
  p_formation_date date default null
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  new_id uuid;
  type_id uuid;
begin
  if not public.is_portfolio_owner() then
    raise exception 'Only a portfolio owner with an MFA session can create entities'
      using errcode = 'insufficient_privilege';
  end if;

  if p_entity_type_code is not null then
    select id into type_id from public.entity_types where code = p_entity_type_code;
    if type_id is null then
      raise exception 'Unknown entity type %', p_entity_type_code;
    end if;
  end if;

  insert into public.parties (kind, display_name, created_by)
  values ('entity', p_legal_name, auth.uid())
  returning id into new_id;

  insert into public.legal_entities (id, legal_name, stage, formation_status, entity_type_id,
                                     formation_jurisdiction, formation_date)
  values (new_id, p_legal_name, p_stage, p_formation_status, type_id,
          p_formation_jurisdiction, p_formation_date);

  insert into public.entity_memberships (user_id, entity_id, role, granted_by)
  values (auth.uid(), new_id, 'owner', auth.uid());

  insert into public.ownership_interests (owner_party_id, owned_entity_id, economic_pct, voting_pct, effective_from, notes)
  values (private.person_party_for(auth.uid()), new_id, 100, 100, coalesce(p_formation_date, current_date),
          'Recorded automatically when the business was added');

  return new_id;
end
$$;

-- Backfill: businesses that have no ownership yet are owned 100% by whoever created them.
insert into public.ownership_interests (owner_party_id, owned_entity_id, economic_pct, voting_pct, effective_from, notes)
select private.person_party_for(p.created_by), e.id, 100, 100, coalesce(e.formation_date, e.created_at::date),
       'Recorded automatically when the business was added'
  from public.legal_entities e
  join public.parties p on p.id = e.id
 where p.created_by is not null
   and not exists (select 1 from public.ownership_interests o where o.owned_entity_id = e.id);
