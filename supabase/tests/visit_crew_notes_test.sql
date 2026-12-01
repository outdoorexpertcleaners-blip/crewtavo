-- Database tests for the crew's notes kept apart from the office's instructions (202612010013001_visit_crew_notes):
-- the office writes instructions (notes), the crew and a sub on the visit read them but can't change
-- them, and write their own notes for the office (crew_notes), which the office reads.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema t_cnotes;
grant usage on schema t_cnotes to authenticated, service_role;
create function t_cnotes.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function t_cnotes.error_of(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return null;
exception when others then
  return sqlstate;
end $$;
grant execute on all functions in schema t_cnotes to authenticated, service_role;

-- Olive owns Olive Washing; Carl is on its crew; Sam is a sub.
insert into auth.users (id, email, raw_user_meta_data) values
  ('cb0a0000-0000-0000-0000-000000000001', 'olive@olive-washing.test', '{"full_name": "Olive Owner"}'),
  ('cb0a0000-0000-0000-0000-000000000002', 'carl@olive-washing.test', '{"full_name": "Carl Crew"}'),
  ('cb0a0000-0000-0000-0000-000000000003', 'sam@olive-washing.test', '{"full_name": "Sam Sub"}');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "cb0a0000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Olive Washing', 'paving') as co \gset
commit;
insert into public.memberships (company_id, user_id, role) values (:'co', 'cb0a0000-0000-0000-0000-000000000002', 'field_crew');
insert into public.subcontractors (company_id, name) values (:'co', 'Sam''s Soft Wash') returning id as sub \gset
insert into public.memberships (company_id, user_id, role, subcontractor_id) values (:'co', 'cb0a0000-0000-0000-0000-000000000003', 'subcontractor', :'sub');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "cb0a0000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
insert into public.visits (company_id, kind, title, scheduled_on, address, notes)
  values (:'co', 'task', 'Wash the shed', current_date, '1 Test Ln', 'Back gate code 1234') returning id as visit \gset
insert into public.visit_assignees (company_id, visit_id, user_id) values
  (:'co', :'visit', 'cb0a0000-0000-0000-0000-000000000002'), (:'co', :'visit', 'cb0a0000-0000-0000-0000-000000000003');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "cb0a0000-0000-0000-0000-000000000002", "role": "authenticated"}', true);
select t_cnotes.check((select notes = 'Back gate code 1234' from public.visits where id = :'visit'), 'the crew on it reads the office''s instructions');
select t_cnotes.check(t_cnotes.error_of(format('update public.visits set notes = %L where id = %L', 'Gate was open', :'visit')) = '42501',
  'but can''t change them');
update public.visits set crew_notes = 'Gate was open, dog in the yard' where id = :'visit';
select t_cnotes.check((select crew_notes = 'Gate was open, dog in the yard' and notes = 'Back gate code 1234' from public.visits where id = :'visit'),
  'their own notes for the office save beside the instructions, which stay');
select t_cnotes.check(t_cnotes.error_of(format('update public.visits set crew_notes = %L where id = %L', repeat('a', 5001), :'visit')) = '23514',
  'the crew''s notes run to 5000 characters at most');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "cb0a0000-0000-0000-0000-000000000003", "role": "authenticated"}', true);
select t_cnotes.check(t_cnotes.error_of(format('update public.visits set notes = %L where id = %L', 'No code needed', :'visit')) = '42501',
  'a sub can''t change the instructions either');
update public.visits set crew_notes = 'Done, shed was mossy', status = 'en_route' where id = :'visit';
select t_cnotes.check((select crew_notes = 'Done, shed was mossy' and status = 'en_route' from public.visits where id = :'visit'),
  'a sub writes notes for the office and changes the status');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "cb0a0000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select t_cnotes.check((select crew_notes = 'Done, shed was mossy' from public.visits where id = :'visit'), 'the office reads the crew''s notes');
update public.visits set notes = 'Back gate code 5678' where id = :'visit';
select t_cnotes.check((select notes = 'Back gate code 5678' and crew_notes = 'Done, shed was mossy' from public.visits where id = :'visit'),
  'the office changes its instructions without touching the crew''s notes');
commit;

\echo 'All visit crew notes tests passed.'
