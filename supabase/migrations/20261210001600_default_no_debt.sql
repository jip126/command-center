-- Patrick (2026-12-10): every business starts with "No outstanding debt" ticked;
-- he unticks it when there is debt to track. Having no expenses is never a setup gap.

alter table public.legal_entities alter column debt_status set default 'none';

-- Existing businesses with no loan or line of credit recorded: no debt.
update public.legal_entities e set debt_status = 'none'
 where e.debt_status = 'unknown'
   and not exists (select 1 from public.financial_accounts f
                    where f.entity_id = e.id and f.is_active and f.account_type in ('loan', 'line_of_credit'));

-- New businesses: tick the debt readiness item straight away. Runs after the
-- readiness seed trigger (triggers fire in name order).
create or replace function private.sync_debt_readiness_on_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.sync_debt_readiness(new.id);
  return new;
end $$;
create trigger legal_entities_sync_debt_on_insert after insert on public.legal_entities
  for each row execute function private.sync_debt_readiness_on_insert();
revoke all on function private.sync_debt_readiness_on_insert() from public, anon;

-- Recording expenses is not a setup step.
delete from public.tasks where template_code = 'bookkeeping';
delete from public.readiness_templates where code = 'bookkeeping';
