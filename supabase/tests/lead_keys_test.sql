-- Database tests for 202612010011001_lead_keys.sql: a lead sent in with the lead key (Facebook Lead
-- Ads through Zapier) finds its client by phone (its last 10 digits, when only one client has it),
-- then by email (when only one has it), or makes a new lead with the lead's source; makes a request
-- from an online form in the brand's Inbound stage, as any online request does (so the office's
-- "new online request" rule covers it); makes nothing the second time for the same lead id; and is
-- the server's alone, as the key itself is (owners and admins see only its last 4 characters).
-- Every person and number here is made up.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tlk;
grant usage on schema tlk to authenticated, service_role;
create function tlk.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
grant execute on all functions in schema tlk to authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('1ead0000-0000-0000-0000-000000000001', 'owner@lead-wash.test', '{"full_name": "Lea Owner"}');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "1ead0000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Lead Wash', 'general', 'America/New_York') as co \gset
-- Already here: Kim (one phone), two clients sharing a phone, and Lou (an email only he has).
insert into public.clients (company_id, display_name, phone, lead_source) values (:'co', 'Kim Known', '(404) 555-0181', null) returning id as kim \gset
insert into public.clients (company_id, display_name, phone, email) values (:'co', 'Sam Shared', '404-555-0182', 'sam@example.com') returning id as sam \gset
insert into public.clients (company_id, display_name, phone) values (:'co', 'Sue Shared', '+1 404 555 0182') returning id as sue \gset
insert into public.clients (company_id, display_name, email, lead_source) values (:'co', 'Lou Email', 'lou@example.com', 'Referral') returning id as lou \gset
insert into public.properties (company_id, client_id, line1) values (:'co', :'kim', '81 Known St') returning id as kim_home \gset
-- Ada, live, and an old archived copy of her on the same phone and email (as CF's archived export brings in).
insert into public.clients (company_id, display_name, phone, email) values (:'co', 'Ada Live', '404-555-0183', 'ada@example.com') returning id as ada \gset
insert into public.clients (company_id, display_name, phone, email, status) values (:'co', 'Ada Old', '(404) 555-0183', 'ada@example.com', 'archived') returning id as ada_old \gset
-- Ola only on an archived record.
insert into public.clients (company_id, display_name, phone, status) values (:'co', 'Ola Archived', '404-555-0184', 'archived') returning id as ola \gset
commit;

\set as_server 'select set_config(''request.jwt.claims'', ''{"role": "service_role"}'', true)'

\o
\echo 'A lead comes in'
\o /dev/null
begin;
set local role service_role;
:as_server;
-- Kim, by her phone written another way, at her own street.
select public.inbound_lead(:'co', 'Kimberly K', null, '+14045550181', '{"line1": "81 Known St."}', 'washing', 'Facebook', 'House washing', 'Services: House washing', '{}', 'fb-1') as kim_lead \gset
-- A number two clients share: the email decides (Sam's).
select public.inbound_lead(:'co', 'Sam S', 'SAM@example.com', '4045550182', '{}', 'washing', 'Facebook', null, null, '{}', 'fb-2') as sam_lead \gset
-- Lou by email; he keeps his own lead source.
select public.inbound_lead(:'co', 'Lou', 'lou@example.com', null, '{}', 'lights', 'Instagram', null, null, '{}', 'fb-3') as lou_lead \gset
-- Someone new, with an address.
select public.inbound_lead(:'co', 'Nia New', 'nia@example.com', '(404) 555-0189', '{"line1": "89 New Rd", "city": "Milton", "postal_code": "30004"}',
                           'washing', 'Facebook', 'Roof cleaning', 'Came in from Facebook.', '{"budget": "$500"}', 'fb-4') as nia_lead \gset
-- A number two clients share and no email: a new lead, not a guess.
select public.inbound_lead(:'co', 'Shay Shared', null, '404-555-0182', '{}', 'washing', null, null, null, '{}', null) as shay_lead \gset
commit;

select tlk.check((:'kim_lead'::jsonb ->> 'client_id')::uuid = :'kim' and (:'kim_lead'::jsonb ->> 'property_id')::uuid = :'kim_home' and not (:'kim_lead'::jsonb ->> 'new_property')::boolean,
                 'a lead is the one client with that phone (its last 10 digits), at their own street');
select tlk.check((select lead_source = 'Facebook' and display_name = 'Kim Known' from public.clients where id = :'kim'), 'who keeps their name, and gets the lead''s source as they had none');
select tlk.check((:'sam_lead'::jsonb ->> 'client_id')::uuid = :'sam', 'a phone two clients share goes by the email');
select tlk.check((:'lou_lead'::jsonb ->> 'client_id')::uuid = :'lou' and (select lead_source = 'Referral' from public.clients where id = :'lou'), 'by email alone, keeping the lead source they had');
select (:'nia_lead'::jsonb ->> 'client_id') as nia \gset
select tlk.check((select status = 'lead' and lead_source = 'Facebook' and email = 'nia@example.com' and sms_consent_at is null from public.clients where id = :'nia'),
                 'someone new is a new lead from the lead''s source, with no consent to texts recorded');
select tlk.check((:'nia_lead'::jsonb ->> 'new_property')::boolean and (select line1 = '89 New Rd' and city = 'Milton' from public.properties where id = (:'nia_lead'::jsonb ->> 'property_id')::uuid), 'at a new property');
select tlk.check((:'shay_lead'::jsonb ->> 'client_id')::uuid not in (:'sam', :'sue'), 'a shared phone and no email makes a new lead, not a guess');
select tlk.check((select source = 'web_form' and stage = 'inbound' and status = 'new' and brand = 'washing' and title = 'Roof cleaning' and details = 'Came in from Facebook.'
                    and answers ->> 'budget' = '$500' and source_id = 'lead:fb-4' and created_by is null
                    from public.requests where id = (:'nia_lead'::jsonb ->> 'request_id')::uuid),
                 'the request is an online one, in the brand''s Inbound stage, with what the lead said');
select tlk.check((select brand = 'lights' and title = 'Instagram lead' from public.requests where id = (:'lou_lead'::jsonb ->> 'request_id')::uuid), 'named after its source when it says nothing else');
select tlk.check((select count(*) = 5 from public.activity where company_id = :'co' and verb = 'request.created'), 'each makes the activity any new online request makes, for the office''s rule');

begin;
set local role service_role;
:as_server;
select public.inbound_lead(:'co', 'Ada', null, '4045550183', '{}', 'washing', 'Facebook', null, null, '{}', 'fb-ada') as ada_lead \gset
select public.inbound_lead(:'co', 'Ada', 'ada@example.com', null, '{}', 'washing', 'Facebook', null, null, '{}', 'fb-ada-2') as ada_mail \gset
select public.inbound_lead(:'co', 'Ola', null, '4045550184', '{}', 'washing', 'Facebook', null, null, '{}', 'fb-ola') as ola_lead \gset
commit;
select tlk.check((:'ada_lead'::jsonb ->> 'client_id')::uuid = :'ada', 'an archived copy on the same phone doesn''t stop the live client matching');
select tlk.check((:'ada_mail'::jsonb ->> 'client_id')::uuid = :'ada', 'nor on the same email');
select tlk.check((:'ola_lead'::jsonb ->> 'client_id')::uuid = :'ola', 'an archived client is still found when nobody live has the phone');

\o
\echo 'The same lead again'
\o /dev/null
begin;
set local role service_role;
:as_server;
select public.inbound_lead(:'co', 'Nia New', 'nia@example.com', '(404) 555-0189', '{}', 'washing', 'Facebook', 'Roof cleaning', null, '{}', 'fb-4') as again \gset
commit;
select tlk.check((:'again'::jsonb ->> 'duplicate')::boolean and :'again'::jsonb ->> 'request_id' = :'nia_lead'::jsonb ->> 'request_id', 'the same lead id again gives back the first request');
select tlk.check((select count(*) = 1 from public.requests where company_id = :'co' and source_id = 'lead:fb-4'), 'and makes nothing new');
select tlk.check((select count(*) = 1 from public.clients where company_id = :'co' and email = 'nia@example.com'), 'not even a client');

\o
\echo 'What it turns down'
\o /dev/null
begin;
set local role service_role;
:as_server;
do $$
declare v_co uuid := (select id from public.companies where name = 'Lead Wash');
begin
  begin perform public.inbound_lead(v_co, 'No Brand', 'x@example.com', null, '{}', null);
    raise exception 'FAIL: a lead with no brand came in';
  exception when invalid_parameter_value then raise notice 'ok - a lead needs its brand'; end;
  begin perform public.inbound_lead(v_co, 'No Way', null, '12', '{}', 'washing');
    raise exception 'FAIL: a lead with no way to reach them came in';
  exception when invalid_parameter_value then raise notice 'ok - a lead needs a phone or an email'; end;
end $$;
commit;

\o
\echo 'The server''s alone'
\o /dev/null
insert into public.lead_keys (company_id, key_hash, hint) values (:'co', repeat('a', 64), 'abcd');
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "1ead0000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select tlk.check((select hint = 'abcd' from public.lead_keys where company_id = :'co'), 'the owner sees the key''s last 4 characters');
do $$
begin
  perform key_hash from public.lead_keys;
  raise exception 'FAIL: the key''s hash could be read';
exception when insufficient_privilege then raise notice 'ok - never its hash';
end $$;
do $$
begin
  perform public.inbound_lead((select id from public.companies where name = 'Lead Wash'), 'Signed In', 'si@example.com', null, '{}', 'washing');
  raise exception 'FAIL: someone signed in sent a lead';
exception when insufficient_privilege then raise notice 'ok - someone signed in can''t send a lead';
end $$;
rollback;
begin;
set local role anon;
do $$
begin
  perform 1 from public.lead_keys;
  raise exception 'FAIL: a visitor could read lead keys';
exception when insufficient_privilege then raise notice 'ok - a visitor can''t read lead keys';
end $$;
rollback;
