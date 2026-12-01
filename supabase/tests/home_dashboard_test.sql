-- Database tests for the daily-glance home page's tables (202612010005001_sales_goals_and_ad_spend.sql,
-- 202612010006001_home_layouts.sql): the owner and admins set the monthly goals and ad spend, the
-- office reads them only with "Finance and metrics", crew and outsiders never; each person reads
-- and writes only their own home layout. Every name here is made up.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema thd;
grant usage on schema thd to anon, authenticated, service_role;
create function thd.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function thd.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
-- How many rows a statement changed, as the person running it (RLS hides rows rather than failing).
create function thd.changed(p_sql text) returns integer language plpgsql as $$
declare n integer;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return n;
end $$;
grant execute on all functions in schema thd to anon, authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('d7000000-0000-0000-0000-000000000001', 'owner@glance.test', '{"full_name": "Gil Owner"}'),
  ('d7000000-0000-0000-0000-000000000002', 'admin@glance.test', '{"full_name": "Ada Admin"}'),
  ('d7000000-0000-0000-0000-000000000003', 'office@glance.test', '{"full_name": "Oli Office"}'),
  ('d7000000-0000-0000-0000-000000000004', 'books@glance.test', '{"full_name": "No Numbers"}'),
  ('d7000000-0000-0000-0000-000000000005', 'crew@glance.test', '{"full_name": "Cal Crew"}'),
  ('d7000000-0000-0000-0000-000000000006', 'other@glance.test', '{"full_name": "Ott Other"}');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d7000000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Glance Wash', 'general', 'America/New_York') as co \gset
-- An office role with "Finance and metrics" switched off.
insert into public.company_roles (company_id, name, base_role, permissions) values (:'co', 'Front desk', 'office', '{sales,invoices}') returning id as desk \gset
insert into public.memberships (company_id, user_id, role) values
  (:'co', 'd7000000-0000-0000-0000-000000000002', 'admin'),
  (:'co', 'd7000000-0000-0000-0000-000000000003', 'office'),
  (:'co', 'd7000000-0000-0000-0000-000000000005', 'field_crew');
insert into public.memberships (company_id, user_id, role, role_id) values (:'co', 'd7000000-0000-0000-0000-000000000004', 'office', :'desk');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d7000000-0000-0000-0000-000000000006", "role": "authenticated"}', true);
select public.create_company('Other Wash', 'general', 'America/New_York') as other \gset
commit;

-- ===== Goals and ad spend ======================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d7000000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
insert into public.sales_goals (company_id, month, brand, amount) values (:'co', '2026-12-01', 'lights', 40000), (:'co', '2026-12-01', 'washing', 5000);
insert into public.marketing_spend (company_id, month, brand, source, amount) values (:'co', '2026-12-01', 'lights', 'Facebook Ads', 650);
select thd.check((select updated_by = 'd7000000-0000-0000-0000-000000000001' from public.sales_goals where company_id = :'co' and brand = 'lights'), 'the owner sets a goal, stamped as theirs');
select thd.expect_error(format('insert into public.sales_goals (company_id, month, brand, amount) values (%L, %L, %L, 1)', :'co', '2026-12-15', 'lights'), 'a goal is for a whole month (its first day)');
select thd.expect_error(format('insert into public.sales_goals (company_id, month, brand, amount) values (%L, %L, %L, 1)', :'co', '2027-01-01', 'roofing'), 'and for washing or lights');
select thd.expect_error(format('insert into public.sales_goals (company_id, month, brand, amount) values (%L, %L, %L, -5)', :'co', '2027-01-01', 'lights'), 'and never below $0');
select thd.expect_error(format('insert into public.sales_goals (company_id, month, brand, amount) values (%L, %L, %L, 1)', :'co', '2026-12-01', 'lights'), 'one goal per month and brand');
select thd.expect_error(format('insert into public.marketing_spend (company_id, month, brand, source, amount) values (%L, %L, %L, %L, 1)', :'co', '2026-12-01', 'lights', 'Facebook Ads'), 'one spend row per month, brand and source');
select thd.expect_error(format('insert into public.marketing_spend (company_id, month, brand, source, amount) values (%L, %L, %L, %L, 1)', :'co', '2026-12-01', 'lights', '  '), 'a spend row needs a source');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d7000000-0000-0000-0000-000000000002", "role": "authenticated"}', true);
select thd.check(thd.changed(format('update public.sales_goals set amount = 42000 where company_id = %L and brand = %L', :'co', 'lights')) = 1, 'an admin changes a goal');
select thd.check(thd.changed(format('insert into public.marketing_spend (company_id, month, brand, source, amount) values (%L, %L, %L, %L, 120)', :'co', '2026-12-01', 'washing', 'Yard signs')) = 1, 'and adds ad spend');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d7000000-0000-0000-0000-000000000003", "role": "authenticated"}', true);
select thd.check((select count(*) from public.sales_goals) = 2 and (select count(*) from public.marketing_spend) = 2, 'the office reads the goals and spend (it has Finance and metrics)');
select thd.check(thd.changed(format('update public.sales_goals set amount = 1 where company_id = %L', :'co')) = 0, 'but can''t change a goal');
select thd.check(thd.changed(format('delete from public.marketing_spend where company_id = %L', :'co')) = 0, 'or delete spend');
select thd.expect_error(format('insert into public.sales_goals (company_id, month, brand, amount) values (%L, %L, %L, 1)', :'co', '2027-02-01', 'lights'), 'or set a goal');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d7000000-0000-0000-0000-000000000004", "role": "authenticated"}', true);
select thd.check((select count(*) from public.sales_goals) = 0 and (select count(*) from public.marketing_spend) = 0, 'an office role without Finance and metrics sees no goals or spend');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d7000000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
select thd.check((select count(*) from public.sales_goals) = 0 and (select count(*) from public.marketing_spend) = 0, 'nor does field crew');
select thd.expect_error(format('insert into public.marketing_spend (company_id, month, brand, source, amount) values (%L, %L, %L, %L, 1)', :'co', '2026-12-01', 'lights', 'Google'), 'who can''t add spend either');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d7000000-0000-0000-0000-000000000006", "role": "authenticated"}', true);
select thd.check((select count(*) from public.sales_goals) = 0, 'another business''s owner sees none of this one''s goals');
select thd.expect_error(format('insert into public.sales_goals (company_id, month, brand, amount) values (%L, %L, %L, 1)', :'co', '2027-03-01', 'lights'), 'and can''t set them');
commit;

set role anon;
select thd.expect_error('select * from public.sales_goals', 'a visitor can''t read the goals');
select thd.expect_error('select * from public.marketing_spend', 'or the spend');
reset role;

-- ===== Home layouts: each person's own =========================================================
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d7000000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
insert into public.home_layouts (company_id, user_id, layout, brand) values (:'co', 'd7000000-0000-0000-0000-000000000001', '{"order": ["owed", "today"], "hidden": ["kpis"]}', 'lights');
select thd.check((select brand from public.home_layouts where user_id = 'd7000000-0000-0000-0000-000000000001') = 'lights', 'the owner saves their layout and brand');
select thd.expect_error(format('insert into public.home_layouts (company_id, user_id) values (%L, %L)', :'co', 'd7000000-0000-0000-0000-000000000003'), 'but not someone else''s');
select thd.expect_error(format('update public.home_layouts set brand = %L where user_id = %L', 'everything', 'd7000000-0000-0000-0000-000000000001'), 'and only Both, washing or lights');
select thd.expect_error(format('update public.home_layouts set layout = %L::jsonb where user_id = %L', '[1, 2]', 'd7000000-0000-0000-0000-000000000001'), 'and a layout that''s an object');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d7000000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
insert into public.home_layouts (company_id, user_id, brand) values (:'co', 'd7000000-0000-0000-0000-000000000005', 'washing');
select thd.check((select count(*) from public.home_layouts) = 1, 'field crew save their own and see only it');
select thd.check(thd.changed(format('update public.home_layouts set brand = %L where user_id = %L', 'both', 'd7000000-0000-0000-0000-000000000001')) = 0, 'and can''t change the owner''s');
select thd.check(thd.changed(format('delete from public.home_layouts where user_id = %L', 'd7000000-0000-0000-0000-000000000001')) = 0, 'or delete it');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d7000000-0000-0000-0000-000000000002", "role": "authenticated"}', true);
select thd.check((select count(*) from public.home_layouts) = 0, 'even an admin sees nobody else''s layout');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d7000000-0000-0000-0000-000000000006", "role": "authenticated"}', true);
select thd.expect_error(format('insert into public.home_layouts (company_id, user_id) values (%L, %L)', :'co', 'd7000000-0000-0000-0000-000000000006'), 'someone not on the team can''t keep a layout in this business');
commit;

-- Someone who leaves the team keeps no access to their old layout.
update public.memberships set active = false where company_id = :'co' and user_id = 'd7000000-0000-0000-0000-000000000005';
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d7000000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
select thd.check((select count(*) from public.home_layouts) = 0, 'someone who left the team no longer reads their layout there');
commit;

