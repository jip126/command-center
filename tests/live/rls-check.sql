-- Live security check for the real Supabase project.
-- Paste into Supabase > SQL Editor and run. It creates two throwaway test
-- users and businesses inside a transaction, acts as each of them the way
-- the API does, checks that neither can see or change the other's data,
-- then ROLLS BACK so nothing is left behind. Needs no keys or passwords.
-- Success: the last result reads "All live security checks passed".
-- Failure: the editor shows an error naming the check that failed.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000000a', 'rls-check-a@example.invalid'),
  ('00000000-0000-4000-8000-00000000000b', 'rls-check-b@example.invalid');
insert into public.portfolio_owners (user_id) values
  ('00000000-0000-4000-8000-00000000000a'), ('00000000-0000-4000-8000-00000000000b');

-- User A creates a business with an EIN.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated","aal":"aal2"}', true);
do $$
declare e uuid;
begin
  e := public.create_legal_entity('RLS Check A LLC', 'development', 'formed', 'llc', 'FL', '2026-01-01');
  insert into public.entity_identifiers (entity_id, kind, value) values (e, 'ein', '00-0000000');
  perform set_config('rlscheck.entity_a', e::text, true);
end $$;
reset role;

-- User B creates a business.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000b","role":"authenticated","aal":"aal2"}', true);
do $$
declare e uuid;
begin
  e := public.create_legal_entity('RLS Check B LLC', 'development', 'not_formed');
  perform set_config('rlscheck.entity_b', e::text, true);
end $$;

-- As B: nothing of A's is visible or writable.
do $$
declare
  a uuid := current_setting('rlscheck.entity_a')::uuid;
  n int;
begin
  select count(*) into n from public.legal_entities where id = a;
  if n <> 0 then raise exception 'CHECK FAILED: B can read A''s entity'; end if;
  select count(*) into n from public.entity_identifiers where entity_id = a;
  if n <> 0 then raise exception 'CHECK FAILED: B can read A''s EIN'; end if;
  select count(*) into n from public.accounts where entity_id = a;
  if n <> 0 then raise exception 'CHECK FAILED: B can read A''s chart of accounts'; end if;
  select count(*) into n from public.audit_log where entity_id = a;
  if n <> 0 then raise exception 'CHECK FAILED: B can read A''s audit log'; end if;
  select count(*) into n from public.trial_balance where entity_id = a;
  if n <> 0 then raise exception 'CHECK FAILED: B can read A''s trial balance'; end if;
  update public.legal_entities set legal_name = 'hijacked' where id = a;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'CHECK FAILED: B can update A''s entity'; end if;
  begin
    insert into public.entity_memberships (user_id, entity_id, role)
    values ('00000000-0000-4000-8000-00000000000b', a, 'owner');
    raise exception 'CHECK FAILED: B can grant itself access to A';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.journal_entries (entity_id, entry_date) values (a, current_date);
    raise exception 'CHECK FAILED: B can write into A''s ledger';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.audit_log;
    raise exception 'CHECK FAILED: audit log can be deleted';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- A session that has not passed MFA sees nothing, even its own data.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated","aal":"aal1"}', true);
do $$
declare n int;
begin
  select count(*) into n from public.legal_entities;
  if n <> 0 then raise exception 'CHECK FAILED: a session without MFA can read data'; end if;
end $$;
reset role;

-- The anonymous role has no access to business tables.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  begin
    perform 1 from public.legal_entities limit 1;
    raise exception 'CHECK FAILED: anonymous visitors can query businesses';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- Posted entries stay balanced and immutable.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated","aal":"aal2"}', true);
do $$
declare
  a uuid := current_setting('rlscheck.entity_a')::uuid;
  e uuid;
begin
  insert into public.journal_entries (entity_id, entry_date, memo) values (a, current_date, 'rls check') returning id into e;
  insert into public.journal_lines (entry_id, entity_id, line_no, account_id, debit_minor)
    select e, a, 1, id, 1000 from public.accounts where entity_id = a and code = '6500';
  insert into public.journal_lines (entry_id, entity_id, line_no, account_id, credit_minor)
    select e, a, 2, id, 900 from public.accounts where entity_id = a and code = '3000';
  begin
    perform public.post_journal_entry(e);
    raise exception 'CHECK FAILED: an unbalanced entry was posted';
  exception when check_violation then null;
  end;
  update public.journal_lines set credit_minor = 1000 where entry_id = e and line_no = 2;
  perform public.post_journal_entry(e);
  begin
    update public.journal_entries set memo = 'edited' where id = e;
    raise exception 'CHECK FAILED: a posted entry was edited';
  exception when check_violation then null;
  end;
end $$;
reset role;

rollback;

select 'All live security checks passed' as result;
