-- Database tests for the safety locks on texts and emails (202611300001001_sending_locks.sql):
-- settings.sending is only the server's to change. An owner saving settings another way (a page
-- that saves them all, or merge_company_settings) keeps it as it was, so nobody can switch a brand
-- live past the API's checks (owners and admins, a second yes, never on the test site). The server
-- changes it. A new business has none, which the app reads as test mode.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema t_snd;
grant usage on schema t_snd to authenticated, service_role;
create function t_snd.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function t_snd.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;
grant execute on all functions in schema t_snd to authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('e7d50000-0000-0000-0000-000000000001', 'owen@owen-wash.test', '{"full_name": "Owen Wash"}');
\set owen 'e7d50000-0000-0000-0000-000000000001'

begin;
set local role authenticated;
select t_snd.as_user(:'owen');
select public.create_company('Owen Wash', 'general') as co \gset
commit;

\o
\echo 'Sending settings'
\o /dev/null

select t_snd.check((select not (settings ? 'sending') from public.companies where id = :'co'), 'a new business has no sending settings: the app reads that as test mode');

-- The server sets them up (as routes/sending.ts does, with its key).
begin;
set local role service_role;
select public.set_sending_settings(:'co', '{"washing": "test", "lights": "test", "test_phones": ["+14705550101"]}');
commit;
select t_snd.check((select settings -> 'sending' ->> 'washing' = 'test' and settings -> 'sending' -> 'test_phones' = '["+14705550101"]' from public.companies where id = :'co'),
  'the server changes them');

begin;
set local role authenticated;
select t_snd.as_user(:'owen');
select public.merge_company_settings(:'co', '{"sending": {"washing": "live"}, "payment_terms_days": 20}');
update public.companies set settings = jsonb_set(settings, '{sending}', '{"washing": "live", "lights": "live"}') where id = :'co';
update public.companies set settings = settings - 'sending' where id = :'co';
commit;
select t_snd.check((select settings -> 'sending' ->> 'washing' = 'test' and settings -> 'sending' ->> 'lights' = 'test' from public.companies where id = :'co'),
  'the owner can''t switch a brand live, or remove the lock, by saving settings another way');
select t_snd.check((select (settings ->> 'payment_terms_days')::int = 20 from public.companies where id = :'co'), 'while the rest of what they saved is saved');
select t_snd.check(not has_function_privilege('authenticated', 'public.set_sending_settings(uuid, jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.set_sending_settings(uuid, jsonb)', 'execute'), 'and nobody signed in can call the server''s way');

begin;
set local role service_role;
select public.set_sending_settings(:'co', '{"washing": "live"}');
commit;
select t_snd.check((select settings -> 'sending' ->> 'washing' = 'live' and settings -> 'sending' -> 'test_phones' = '["+14705550101"]' from public.companies where id = :'co'),
  'the server switches one live, keeping the rest');

\echo 'All sending lock tests passed.'
