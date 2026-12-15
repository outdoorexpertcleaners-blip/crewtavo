-- Database tests for 202612150001001_quotes_claim_open_request.sql (rules from
-- 202612150002001_quotes_claim_open_request_rules.sql): a quote made with "New quote"
-- (no request) takes on its client's one open request when it stops being a draft, so that lead
-- leaves Inbound Lead on the sales board. Sent → the request is Quoted; made straight into a job →
-- Converted. Two open requests, a change order, a template, a quote brought in from another system
-- or anything done while an import runs leave the requests as they are. A request for the other
-- brand, or one another live quote already answers, doesn't count.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tqr;
grant usage on schema tqr to authenticated, service_role;
create function tqr.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function tqr.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
create function tqr.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;
create function tqr.status(p_request uuid) returns text language sql as $$
  select status from public.requests where id = p_request
$$;
create function tqr.request_of(p_quote uuid) returns uuid language sql as $$
  select request_id from public.quotes where id = p_quote
$$;
grant execute on all functions in schema tqr to authenticated, service_role;

\set owner 'a5c30000-0000-0000-0000-000000000151'

begin;
insert into auth.users (id, email, raw_user_meta_data) values (:'owner', 'owner@claim-wash.test', '{"full_name": "Olive Owner"}');
set local role authenticated;
select tqr.as_user(:'owner');
select public.create_company('Claim Wash', 'general') as co \gset
reset role;

-- ===== One open request: the quote is for it =====
insert into public.clients (company_id, display_name) values (:'co', 'Ann Onerequest') returning id as ann \gset
insert into public.requests (company_id, client_id, title) values (:'co', :'ann', 'House wash') returning id as ann_req \gset
-- Requests that aren't open don't count: one quoted already, one archived.
insert into public.requests (company_id, client_id, title, status) values (:'co', :'ann', 'Last year''s', 'quoted') returning id as ann_quoted \gset
insert into public.requests (company_id, client_id, title, status) values (:'co', :'ann', 'Never mind', 'archived') returning id as ann_archived \gset
insert into public.quotes (company_id, client_id, title) values (:'co', :'ann', 'House wash') returning id as ann_q \gset
insert into public.quote_line_items (company_id, quote_id, name, unit_price) values (:'co', :'ann_q', 'House washing', 450);
update public.quotes set title = 'House wash and driveway' where id = :'ann_q';
select tqr.check(tqr.request_of(:'ann_q') is null and tqr.status(:'ann_req') = 'new', 'while the quote is a draft, and is edited, the request is left as it came in');
update public.quotes set status = 'sent', sent_at = now() where id = :'ann_q';
select tqr.check(tqr.request_of(:'ann_q') = :'ann_req'::uuid and tqr.status(:'ann_req') = 'quoted',
  'sending a quote made with New quote links it to the client''s one open request, which becomes Quoted');
select tqr.check(tqr.status(:'ann_quoted') = 'quoted' and tqr.status(:'ann_archived') = 'archived', 'the client''s other requests stay as they were');

-- Booked for an assessment counts as open too, and approving is enough.
insert into public.clients (company_id, display_name) values (:'co', 'Abe Approved') returning id as abe \gset
insert into public.requests (company_id, client_id, title, status) values (:'co', :'abe', 'Roof wash', 'assessment_complete') returning id as abe_req \gset
insert into public.quotes (company_id, client_id, title) values (:'co', :'abe', 'Roof wash') returning id as abe_q \gset
update public.quotes set status = 'approved', approved_at = now() where id = :'abe_q';
select tqr.check(tqr.request_of(:'abe_q') = :'abe_req'::uuid and tqr.status(:'abe_req') = 'quoted', 'a quote approved straight from a draft takes the request too');

-- ===== Made straight into a job: the request is Converted =====
insert into public.clients (company_id, display_name) values (:'co', 'Ben Booked') returning id as ben \gset
insert into public.requests (company_id, client_id, title, status) values (:'co', :'ben', 'Gutter cleaning', 'assessment_scheduled') returning id as ben_req \gset
insert into public.quotes (company_id, client_id, title) values (:'co', :'ben', 'Gutter cleaning') returning id as ben_q \gset
insert into public.quote_line_items (company_id, quote_id, name, unit_price) values (:'co', :'ben_q', 'Gutters', 200);
select public.convert_quote_to_job(:'ben_q') as ben_job \gset
select tqr.check(tqr.request_of(:'ben_q') = :'ben_req'::uuid and tqr.status(:'ben_req') = 'converted',
  'a draft made straight into a job links the request, which becomes Converted');

-- ===== Two open requests: we can't tell which, so neither moves =====
insert into public.clients (company_id, display_name) values (:'co', 'Cal Tworequests') returning id as cal \gset
insert into public.requests (company_id, client_id, title) values (:'co', :'cal', 'Patio') returning id as cal_one \gset
insert into public.requests (company_id, client_id, title, status) values (:'co', :'cal', 'Fence', 'assessment_scheduled') returning id as cal_two \gset
insert into public.quotes (company_id, client_id, title) values (:'co', :'cal', 'Patio') returning id as cal_q \gset
update public.quotes set status = 'sent', sent_at = now() where id = :'cal_q';
select tqr.check(tqr.request_of(:'cal_q') is null and tqr.status(:'cal_one') = 'new' and tqr.status(:'cal_two') = 'assessment_scheduled',
  'with two open requests the quote stays without one and both stay open');

-- ===== No open request: nothing to link =====
insert into public.clients (company_id, display_name) values (:'co', 'Nia Norequest') returning id as nia \gset
insert into public.quotes (company_id, client_id, title) values (:'co', :'nia', 'Deck') returning id as nia_q \gset
update public.quotes set status = 'sent', sent_at = now() where id = :'nia_q';
select tqr.check(tqr.request_of(:'nia_q') is null and (select status = 'sent' from public.quotes where id = :'nia_q'), 'a client with no open request: the quote is sent as usual');

-- ===== A request at another of the client's properties is another job =====
insert into public.clients (company_id, display_name) values (:'co', 'Pia Twoplaces') returning id as pia \gset
insert into public.properties (company_id, client_id, line1) values (:'co', :'pia', '1 Home Road') returning id as pia_home \gset
insert into public.properties (company_id, client_id, line1) values (:'co', :'pia', '2 Lake Road') returning id as pia_lake \gset
insert into public.requests (company_id, client_id, property_id, title) values (:'co', :'pia', :'pia_lake', 'Dock wash') returning id as pia_req \gset
insert into public.quotes (company_id, client_id, property_id, title) values (:'co', :'pia', :'pia_home', 'House wash') returning id as pia_q \gset
update public.quotes set status = 'sent', sent_at = now() where id = :'pia_q';
select tqr.check(tqr.request_of(:'pia_q') is null and tqr.status(:'pia_req') = 'new', 'a quote for the home leaves the request for the lake house open');

-- ===== A change order is for a job, not a lead =====
insert into public.clients (company_id, display_name) values (:'co', 'Dee Changeorder') returning id as dee \gset
insert into public.requests (company_id, client_id, title) values (:'co', :'dee', 'Window cleaning') returning id as dee_req \gset
insert into public.jobs (company_id, client_id, title) values (:'co', :'dee', 'Window cleaning') returning id as dee_job \gset
insert into public.quotes (company_id, client_id, title, change_order_for) values (:'co', :'dee', 'Change order: screens', :'dee_job') returning id as dee_q \gset
update public.quotes set status = 'sent', sent_at = now() where id = :'dee_q';
select tqr.check(tqr.request_of(:'dee_q') is null and tqr.status(:'dee_req') = 'new', 'a change order leaves the client''s request alone');

-- ===== A template has no client and is never sent =====
insert into public.quotes (company_id, title, is_template) values (:'co', 'Standard house wash', true) returning id as tmpl \gset
select tqr.expect_error(format('update public.quotes set status = %L where id = %L', 'sent', :'tmpl'), 'a template can''t be sent (it stays a draft)');
select tqr.check(tqr.request_of(:'tmpl') is null, 'so a template never takes a request');

-- ===== A quote brought in from another system is history =====
insert into public.clients (company_id, display_name) values (:'co', 'Fay Imported') returning id as fay \gset
insert into public.requests (company_id, client_id, title) values (:'co', :'fay', 'Pressure wash') returning id as fay_req \gset
insert into public.quotes (company_id, client_id, title, source_id) values (:'co', :'fay', 'Pressure wash', 'jobber:9') returning id as fay_q \gset
update public.quotes set status = 'sent', sent_at = now() where id = :'fay_q';
select tqr.check(tqr.request_of(:'fay_q') is null and tqr.status(:'fay_req') = 'new', 'an imported quote leaves the request alone');

-- ===== While an import runs (quiet), nothing is claimed =====
insert into public.clients (company_id, display_name) values (:'co', 'Gus Quiet') returning id as gus \gset
insert into public.requests (company_id, client_id, title) values (:'co', :'gus', 'Lights') returning id as gus_req \gset
insert into public.quotes (company_id, client_id, title) values (:'co', :'gus', 'Lights') returning id as gus_q \gset
select set_config('crewtavo.quiet', 'on', true);
update public.quotes set status = 'sent', sent_at = now() where id = :'gus_q';
select set_config('crewtavo.quiet', '', true);
select tqr.check(tqr.request_of(:'gus_q') is null and tqr.status(:'gus_req') = 'new', 'while quiet, the request is left alone');

-- ===== A quote that already names a request keeps it =====
insert into public.clients (company_id, display_name) values (:'co', 'Hal Hasone') returning id as hal \gset
insert into public.requests (company_id, client_id, title, status) values (:'co', :'hal', 'Driveway', 'quoted') returning id as hal_own \gset
insert into public.requests (company_id, client_id, title) values (:'co', :'hal', 'Roof') returning id as hal_open \gset
insert into public.quotes (company_id, client_id, request_id, title) values (:'co', :'hal', :'hal_own', 'Driveway') returning id as hal_q \gset
update public.quotes set status = 'sent', sent_at = now() where id = :'hal_q';
select tqr.check(tqr.request_of(:'hal_q') = :'hal_own'::uuid and tqr.status(:'hal_open') = 'new', 'a quote made from a request keeps it, and the client''s other open request stays open');

-- ===== A request for the other brand isn't this quote's =====
insert into public.clients (company_id, display_name) values (:'co', 'Lou Lights') returning id as lou \gset
insert into public.requests (company_id, client_id, title, brand) values (:'co', :'lou', 'House wash', 'washing') returning id as lou_req \gset
insert into public.quotes (company_id, client_id, title, brand) values (:'co', :'lou', 'Christmas lights', 'lights') returning id as lou_q \gset
update public.quotes set status = 'sent', sent_at = now() where id = :'lou_q';
select tqr.check(tqr.request_of(:'lou_q') is null and tqr.status(:'lou_req') = 'new', 'a lights quote leaves a washing request alone');
-- With one request per brand, the one of the quote's brand is the only one that counts.
insert into public.clients (company_id, display_name) values (:'co', 'Mo Bothbrands') returning id as mo \gset
insert into public.requests (company_id, client_id, title, brand) values (:'co', :'mo', 'House wash', 'washing') returning id as mo_wash \gset
insert into public.requests (company_id, client_id, title, brand) values (:'co', :'mo', 'Roofline lights', 'lights') returning id as mo_lights \gset
insert into public.quotes (company_id, client_id, title, brand) values (:'co', :'mo', 'Roofline lights', 'lights') returning id as mo_q \gset
update public.quotes set status = 'sent', sent_at = now() where id = :'mo_q';
select tqr.check(tqr.request_of(:'mo_q') = :'mo_lights'::uuid and tqr.status(:'mo_lights') = 'quoted' and tqr.status(:'mo_wash') = 'new',
  'with a washing and a lights request, a lights quote takes the lights one');
-- A brand left blank on either side rules nothing out.
insert into public.clients (company_id, display_name) values (:'co', 'Nell Nobrand') returning id as nell \gset
insert into public.requests (company_id, client_id, title, brand) values (:'co', :'nell', 'Driveway', 'washing') returning id as nell_req \gset
insert into public.quotes (company_id, client_id, title) values (:'co', :'nell', 'Driveway') returning id as nell_q \gset
update public.quotes set status = 'sent', sent_at = now() where id = :'nell_q';
select tqr.check(tqr.request_of(:'nell_q') = :'nell_req'::uuid and tqr.status(:'nell_req') = 'quoted', 'a quote with no brand set still takes the request');

-- ===== A request another quote already answers isn't free =====
insert into public.clients (company_id, display_name) values (:'co', 'Otto Autodraft') returning id as otto \gset
insert into public.requests (company_id, client_id, title) values (:'co', :'otto', 'Patio') returning id as otto_req \gset
insert into public.quotes (company_id, client_id, request_id, title) values (:'co', :'otto', :'otto_req', 'Patio (draft)') returning id as otto_draft \gset
insert into public.quotes (company_id, client_id, title) values (:'co', :'otto', 'Patio') returning id as otto_q \gset
update public.quotes set status = 'sent', sent_at = now() where id = :'otto_q';
select tqr.check(tqr.request_of(:'otto_q') is null and tqr.request_of(:'otto_draft') = :'otto_req'::uuid and tqr.status(:'otto_req') = 'new',
  'a request with its own draft quote is left to that draft');

-- ===== Only from a draft =====
insert into public.clients (company_id, display_name) values (:'co', 'Ivy Later') returning id as ivy \gset
insert into public.quotes (company_id, client_id, title) values (:'co', :'ivy', 'Soft wash') returning id as ivy_q \gset
update public.quotes set status = 'sent', sent_at = now() where id = :'ivy_q';
insert into public.requests (company_id, client_id, title) values (:'co', :'ivy', 'Another job') returning id as ivy_req \gset
update public.quotes set status = 'approved', approved_at = now() where id = :'ivy_q';
select tqr.check(tqr.request_of(:'ivy_q') is null and tqr.status(:'ivy_req') = 'new', 'a request that came in after the quote was sent isn''t taken when it''s approved');
rollback;

\echo 'All quote claims open request tests passed.'
