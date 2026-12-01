-- Database tests for 202612010010001_quote_form_options.sql: a booking form's look (intake_forms.look)
-- starts empty, holds a small JSON object only, is saved by the office like the rest of the form and
-- never another business's; and the new kinds of question are kept as questions like any other.
-- (The live washing form's own values are a data change for one business only: there's none here.)
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tqf;
grant usage on schema tqf to authenticated, service_role;
create function tqf.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
grant execute on all functions in schema tqf to authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('0f0f0000-0000-0000-0000-000000000001', 'owner@form-look.test', '{"full_name": "Flo Owner"}'),
  ('0f0f0000-0000-0000-0000-000000000002', 'owner@other-look.test', '{"full_name": "Oli Other"}');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "0f0f0000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Form Look Wash', 'general', 'America/New_York') as co \gset
insert into public.intake_forms (company_id, slug, name, questions) values (:'co', 'washing-quote', 'Free Pressure Washing Quote',
  '[{"key": "how_did_you_hear_about_us", "label": "How did you hear about us?", "type": "heard_about", "required": true, "options": ["Google", "Other"]}]')
  returning id as form \gset
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "0f0f0000-0000-0000-0000-000000000002", "role": "authenticated"}', true);
select public.create_company('Other Look Wash', 'general', 'America/New_York') as other \gset
commit;

select tqf.check((select look = '{}'::jsonb from public.intake_forms where id = :'form'), 'a form starts with no look of its own');
select tqf.check((select questions -> 0 ->> 'type' = 'heard_about' from public.intake_forms where id = :'form'), 'a "How did you hear about us?" question is kept like any other');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "0f0f0000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
update public.intake_forms set look = '{"accent": "#005DC8", "font": "Jost", "header": "We''ll get back to you within 24 hours."}' where id = :'form';
commit;
select tqf.check((select look ->> 'accent' = '#005DC8' and look ->> 'font' = 'Jost' from public.intake_forms where id = :'form'), 'the owner saves its color, font and line');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "0f0f0000-0000-0000-0000-000000000002", "role": "authenticated"}', true);
update public.intake_forms set look = '{"accent": "#FF0000"}' where id = :'form';
commit;
select tqf.check((select look ->> 'accent' = '#005DC8' from public.intake_forms where id = :'form'), 'another business can''t change it');

do $$
begin
  begin update public.intake_forms set look = '"blue"' where name = 'Free Pressure Washing Quote';
    raise exception 'FAIL: a look that isn''t an object was saved';
  exception when check_violation then raise notice 'ok - a look is an object'; end;
  begin update public.intake_forms set look = jsonb_build_object('header', repeat('x', 3000)) where name = 'Free Pressure Washing Quote';
    raise exception 'FAIL: a huge look was saved';
  exception when check_violation then raise notice 'ok - and a small one'; end;
end $$;
