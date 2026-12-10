-- Business stages set by Patrick (2026-12-10), in this order:
-- Development, Formation, Pre-launch, Launched, Revenue generating, Profitable, Closing, Closed.
-- Existing businesses move to the nearest new stage; earlier values stay in the audit log.

alter type public.business_stage rename to business_stage_old;
create type public.business_stage as enum (
  'development', 'formation', 'pre_launch', 'launched', 'revenue_generating', 'profitable', 'closing', 'closed'
);

drop function public.create_legal_entity(text, public.business_stage_old, public.formation_status, text, text, date);

alter table public.legal_entities alter column stage drop default;
alter table public.legal_entities alter column stage type public.business_stage using (
  case stage::text
    when 'idea' then 'development'
    when 'planning' then 'development'
    when 'launching' then 'launched'
    when 'established' then 'revenue_generating'
    when 'suspended' then 'closing'
    else stage::text
  end
)::public.business_stage;
alter table public.legal_entities alter column stage set default 'development';
drop type public.business_stage_old;

create or replace function public.create_legal_entity(
  p_legal_name text,
  p_stage public.business_stage default 'development',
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
revoke all on function public.create_legal_entity(text, public.business_stage, public.formation_status, text, text, date) from public, anon;
grant execute on function public.create_legal_entity(text, public.business_stage, public.formation_status, text, text, date) to authenticated;
