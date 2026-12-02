-- Database tests for the nightly Customer Factor + GoHighLevel mirror (202612010001001_cf_ghl_import.sql):
-- it comes in quietly (no activity, so no automations or sequences, no notices and no calendar push),
-- records no consent to texts for the numbers it brings, runs twice without adding anything twice,
-- brings its own records up to date in place (a status CF changed, a prospect who became a customer,
-- even on a client it only linked), only links a client the app made itself, never lets a GHL contact
-- rewrite a CF client, keeps its quotes from being sent or answered and its visits out of "Re-engage
-- past clients" (which still leaves out anyone quoted lately), and is the server's alone. GoHighLevel's
-- deals come in as quotes of their own (202612010004001_ghl_deal_quotes.sql), worth the deal and dated
-- the day it was made, are kept from being sent or answered the same way, and are archived when GHL no
-- longer has the deal (back again if it does). A lead's stage or brand chosen in the app is kept by later
-- imports (202612010014001_import_keeps_app_lead_stage.sql). Every person and number
-- here is made up.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema cfg;
grant usage on schema cfg to authenticated, service_role;
create function cfg.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function cfg.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
grant execute on all functions in schema cfg to authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('cf610000-0000-0000-0000-000000000001', 'owner@mirror-wash.test', '{"full_name": "Owen Owner"}');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "cf610000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Mirror Wash', 'general', 'America/New_York') as co \gset
-- A client the office made itself, with a number: the import only links it.
insert into public.clients (company_id, display_name, phone, notes) values (:'co', 'Office Made', '+14045550150', 'Typed in the app') returning id as officemade \gset
-- Another the office made, that CF has as a prospect and later as a customer.
insert into public.clients (company_id, display_name, phone) values (:'co', 'Office Prospect', '+14045550160') returning id as officeprospect \gset
commit;

-- Quote alerts on for anything over $1, and every lead handed to the owner: the import tells nobody, so
-- neither may make a notice.
update public.companies set settings = jsonb_set(coalesce(settings, '{}'), '{quotes}', coalesce(settings -> 'quotes', '{}') || '{"alert_over": 1}') where id = :'co';
insert into public.sales_areas (company_id, zip, user_id) values (:'co', '', 'cf610000-0000-0000-0000-000000000001');

-- The server, as the API calls it.
\set as_server 'select set_config(''request.jwt.claims'', ''{"role": "service_role"}'', true)'

\o
\echo 'Bringing it in'
\o /dev/null

begin;
set local role service_role;
:as_server;
select public.import_cf_ghl(:'co', 'clients', jsonb_build_array(
  jsonb_build_object('source_id', 'cf:C424', 'display_name', 'Ada Example', 'phone', '+14045550101', 'email', 'ada@example.com', 'status', 'active',
    'tags', jsonb_build_array('brand-washing'), 'sms_opt_out', false, 'created_on', '2023-03-14',
    'custom', jsonb_build_object('cf_id', 'C424', 'ghl_contact_id', 'ghlAda', 'cf_date_added', '2023-03-14'),
    'property', jsonb_build_object('line1', '10 Test Way', 'city', 'Milton', 'region', 'GA', 'postal_code', '30004')),
  jsonb_build_object('source_id', 'cf:P424', 'display_name', 'Dee Prospect', 'phone', '+14045550105', 'email', 'dee@example.com', 'status', 'lead',
    'sms_opt_out', true, 'email_opt_out', true, 'custom', jsonb_build_object('cf_id', 'P424')),
  jsonb_build_object('source_id', 'cf:C425', 'id', :'officemade', 'display_name', 'Renamed By Import', 'phone', '+14045550150', 'status', 'archived',
    'custom', jsonb_build_object('cf_id', 'C425')),
  jsonb_build_object('source_id', 'cf:P500', 'id', :'officeprospect', 'display_name', 'Renamed By Import', 'phone', '+14045550160', 'status', 'lead',
    'custom', jsonb_build_object('cf_id', 'P500'))
)) as first_clients \gset
commit;

select id as ada from public.clients where company_id = :'co' and custom_fields ->> 'source_id' = 'cf:C424' \gset
select id as dee from public.clients where company_id = :'co' and custom_fields ->> 'source_id' = 'cf:P424' \gset

select cfg.check((select status = 'active' and custom_fields ->> 'cf_id' = 'C424' and custom_fields ->> 'ghl_contact_id' = 'ghlAda'
                    and tags = '{brand-washing}' and created_at::date = '2023-03-14' from public.clients where id = :'ada'), 'a CF customer comes in active, with its CF and GHL IDs');
select cfg.check((select count(*) = 1 from public.properties where client_id = :'ada' and line1 = '10 Test Way'), 'with its property');
select cfg.check((select sms_consent_at is null and sms_consent_source is null from public.clients where id = :'ada'), 'and no consent to texts recorded for its number');
select cfg.check((select sms_opt_out_at is not null and status = 'lead' from public.clients where id = :'dee'), 'someone who texted STOP in GHL comes in opted out');
select cfg.check((select marketing_opt_out from public.clients where id = :'dee'), 'and someone who unsubscribed from email in GHL gets no marketing email');
select cfg.check((select display_name = 'Office Made' and status = 'lead' and notes = 'Typed in the app' and custom_fields ->> 'cf_id' = 'C425'
                    and not custom_fields ? 'source_id' from public.clients where id = :'officemade'), 'a client the app made is only linked: its CF ID noted, nothing else changed');
select cfg.check((select count(*) = 3 from public.custom_field_definitions where company_id = :'co' and record_type = 'client' and key in ('cf_id', 'ghl_contact_id', 'cf_date_added')), 'the fields that show where a client came from are made');

begin;
set local role service_role;
:as_server;
select public.import_cf_ghl(:'co', 'quotes', jsonb_build_array(
  jsonb_build_object('source_id', 'cf:est:C424:2026-11-02', 'client_id', :'ada', 'title', 'Roof Cleaning', 'status', 'sent', 'cf_status', 'Pending Sent Only',
    'brand', 'washing', 'created_on', '2026-11-02', 'pipeline_stage', 'quote_sent',
    'lines', jsonb_build_array(jsonb_build_object('name', 'Roof Cleaning', 'quantity', 1, 'unit_price', 1200))),
  jsonb_build_object('source_id', 'cf:est:P424:2026-09-22', 'client_id', :'dee', 'title', 'House Washing', 'status', 'draft', 'cf_status', 'Open',
    'brand', 'washing', 'created_on', '2026-09-22',
    'lines', jsonb_build_array(jsonb_build_object('name', 'House Washing', 'quantity', 1, 'unit_price', 700))),
  jsonb_build_object('source_id', 'cf:est:P500:2026-10-01', 'client_id', :'officeprospect', 'title', 'Driveway Cleaning', 'status', 'sent', 'cf_status', 'Pending Sent Only',
    'brand', 'washing', 'created_on', '2026-10-01',
    'lines', jsonb_build_array(jsonb_build_object('name', 'Driveway Cleaning', 'quantity', 1, 'unit_price', 250)))
));
select public.import_cf_ghl(:'co', 'jobs', jsonb_build_array(
  jsonb_build_object('source_id', 'cf:job:C424:2024-06-03', 'client_id', :'ada', 'title', 'House Washing', 'done_on', '2024-06-03', 'invoice_numbers', jsonb_build_array('1201'),
    'lines', jsonb_build_array(jsonb_build_object('name', 'House Washing', 'description', 'Soft wash', 'quantity', 1, 'unit_price', 450)))
));
select public.import_cf_ghl(:'co', 'requests', jsonb_build_array(
  jsonb_build_object('source_id', 'ghl:opp:o1', 'client_id', :'dee', 'title', 'Washing lead', 'details', 'From GoHighLevel: Inbound Lead.', 'brand', 'washing', 'stage', 'inbound', 'created_on', '2026-11-20')
));
commit;

select id as roof from public.quotes where company_id = :'co' and source_id = 'cf:est:C424:2026-11-02' \gset
select id as wash_job from public.jobs where company_id = :'co' and source_id = 'cf:job:C424:2024-06-03' \gset
select cfg.check((select status = 'sent' and total = 1200 and pipeline_stage = 'quote_sent' and brand = 'washing' and sent_at::date = '2026-11-02'
                    and custom_fields ->> 'cf_status' = 'Pending Sent Only' from public.quotes where id = :'roof'), 'an estimate comes in as a sent quote with its line and total');
select cfg.check((select status = 'completed' and total = 450 and custom_fields ->> 'cf_invoice' = '1201' from public.jobs where id = :'wash_job'), 'past work comes in as a completed job');
select cfg.check((select count(*) = 1 from public.visits where job_id = :'wash_job' and status = 'completed' and scheduled_on = '2024-06-03'), 'with its one completed visit that day');
select cfg.check((select stage = 'inbound' and status = 'new' and brand = 'washing' from public.requests where company_id = :'co' and source_id = 'ghl:opp:o1'), 'an open GHL lead comes in as a request in its stage');
select cfg.check((select count(*) = 0 from public.activity where company_id = :'co' and subject_type in ('client', 'quote', 'job', 'request', 'visit')
                    and created_at > now() - interval '1 minute' and subject_id <> :'officemade'), 'quietly: no activity, so no automations, sequences or notices');
select cfg.check((select count(*) = 0 from public.automation_runs where company_id = :'co'), 'and no automation runs');
select cfg.check((select count(*) = 0 from public.outbox where company_id = :'co' and topic = 'calendar.visit'), 'and nothing for the calendar');
select cfg.check((select count(*) = 0 from public.notifications where company_id = :'co'), 'and no notices: no quote alert, no "this lead is yours"');
select cfg.check((select count(*) = 0 from public.quote_alerts where company_id = :'co'), 'nor a quote alert kept for later');
select cfg.check((select public.quote_send_problem(:'roof')) like '%Customer Factor history%', 'an imported quote can''t be sent');
select cfg.check((select count(*) = 0 from private.inactive_clients(:'co', 1, now()) where client_id = :'ada'), 'its old visit doesn''t make the client due a re-engage email');

-- "Re-engage past clients" still leaves out anyone quoted (or who turned a quote down) in the last
-- six months, as 20261031000230_automated_campaign_fixes.sql has it: the import's version of the
-- function keeps that.
insert into public.clients (company_id, display_name, email) values (:'co', 'Long Gone', 'long.gone@example.com') returning id as long_gone \gset
insert into public.clients (company_id, display_name, email) values (:'co', 'Quoted Lately', 'quoted.lately@example.com') returning id as quoted_lately \gset
insert into public.jobs (company_id, client_id, title, status) values (:'co', :'long_gone', 'Cleanup', 'completed') returning id as long_gone_job \gset
insert into public.visits (company_id, job_id, title, kind, status, scheduled_on, completed_at)
values (:'co', :'long_gone_job', 'Cleanup', 'job', 'completed', (now() - interval '400 days')::date, now() - interval '400 days');
insert into public.jobs (company_id, client_id, title, status) values (:'co', :'quoted_lately', 'Cleanup', 'completed') returning id as quoted_lately_job \gset
insert into public.visits (company_id, job_id, title, kind, status, scheduled_on, completed_at)
values (:'co', :'quoted_lately_job', 'Cleanup', 'job', 'completed', (now() - interval '400 days')::date, now() - interval '400 days');
insert into public.quotes (company_id, client_id, title, status) values (:'co', :'quoted_lately', 'Patio', 'lost');
select cfg.check((select count(*) = 1 from private.inactive_clients(:'co', 1, now()) where client_id = :'long_gone'), 'a client the app did work for long ago is due a re-engage email');
select cfg.check((select count(*) = 0 from private.inactive_clients(:'co', 1, now()) where client_id = :'quoted_lately'), 'but not one who turned down a quote lately');

\o
\echo 'Again, and changed'
\o /dev/null

begin;
set local role service_role;
:as_server;
-- The same rows: nothing new.
select public.import_cf_ghl(:'co', 'jobs', jsonb_build_array(
  jsonb_build_object('source_id', 'cf:job:C424:2024-06-03', 'client_id', :'ada', 'title', 'House Washing', 'done_on', '2024-06-03', 'invoice_numbers', jsonb_build_array('1201'),
    'lines', jsonb_build_array(jsonb_build_object('name', 'House Washing', 'description', 'Soft wash', 'quantity', 1, 'unit_price', 450)))
)) as again \gset
-- Accepted in CF since: the same quote, approved.
select public.import_cf_ghl(:'co', 'quotes', jsonb_build_array(
  jsonb_build_object('source_id', 'cf:est:C424:2026-11-02', 'client_id', :'ada', 'title', 'Roof Cleaning', 'status', 'approved', 'cf_status', 'Accepted',
    'brand', 'washing', 'created_on', '2026-11-02',
    'lines', jsonb_build_array(jsonb_build_object('name', 'Roof Cleaning', 'quantity', 1, 'unit_price', 1150)))
));
-- Dee became customer C900: her client, quote and all follow.
select public.import_cf_ghl(:'co', 'clients', jsonb_build_array(
  jsonb_build_object('source_id', 'cf:C900', 'id', :'dee', 'display_name', 'Dee Prospect', 'phone', '+14045550105', 'status', 'active', 'sms_opt_out', false,
    'custom', jsonb_build_object('cf_id', 'C900'))
));
-- The office's prospect became customer C501 in CF: the import only linked that client, and its quote
-- still follows the new ID.
select public.import_cf_ghl(:'co', 'clients', jsonb_build_array(
  jsonb_build_object('source_id', 'cf:C501', 'id', :'officeprospect', 'display_name', 'Renamed By Import', 'phone', '+14045550160', 'status', 'active',
    'custom', jsonb_build_object('cf_id', 'C501'))
));
-- Ada's GHL contact, one night without CF's files: it adds its tags to her, and changes nothing else.
select public.import_cf_ghl(:'co', 'clients', jsonb_build_array(
  jsonb_build_object('source_id', 'ghl:ghlAda', 'id', :'ada', 'display_name', 'Someone Else', 'phone', '+14045550101', 'status', 'lead',
    'tags', jsonb_build_array('from-ghl'), 'custom', jsonb_build_object('ghl_contact_id', 'ghlAda'))
));
-- Over 500 leads still open, in one list: fine, and the one here stays open.
select public.import_cf_ghl(:'co', 'close_requests', (select jsonb_agg('ghl:opp:x' || g) from generate_series(1, 600) g) || '["ghl:opp:o1"]'::jsonb) as kept_open \gset
-- Her GHL lead moved on.
select public.import_cf_ghl(:'co', 'close_requests', '[]'::jsonb) as closed \gset
commit;

select cfg.check((select (e -> 'new')::boolean = false and (e -> 'changed')::boolean = false from jsonb_array_elements(:'again'::jsonb) e), 'the same job again changes nothing');
select cfg.check((select count(*) = 1 from public.jobs where company_id = :'co' and source_id = 'cf:job:C424:2024-06-03'), 'and adds nothing');
select cfg.check((select count(*) = 1 from public.visits where job_id = :'wash_job'), 'not even a visit');
select cfg.check((select id = :'roof' and status = 'approved' and approved_at::date = '2026-11-02' and total = 1150 and pipeline_stage is null
                    from public.quotes where source_id = 'cf:est:C424:2026-11-02' and company_id = :'co'), 'an estimate accepted in CF is the same quote, approved on its day, with its new price');
select cfg.check((select count(*) = 0 from public.notifications where company_id = :'co' and kind in ('quote', 'request')), 'and still nobody is told');
select cfg.check((select count(*) = 1 from public.quotes where company_id = :'co' and source_id = 'cf:est:C501:2026-10-01' and client_id = :'officeprospect')
                 and not exists (select 1 from public.quotes where company_id = :'co' and source_id like 'cf:est:P500:%'),
                 'a linked client''s quote follows the new CF ID when the prospect becomes a customer, so the next night adds no copy');
select cfg.check((select display_name = 'Office Prospect' and custom_fields ->> 'cf_id' = 'C501' and not custom_fields ? 'source_id' from public.clients where id = :'officeprospect'),
                 'and that client is still only linked');
select cfg.check((select status = 'active' and display_name = 'Ada Example' and custom_fields ->> 'source_id' = 'cf:C424' and email = 'ada@example.com'
                    and tags @> '{brand-washing,from-ghl}' from public.clients where id = :'ada'), 'a GHL contact never rewrites a CF client: only its tags are added');
select cfg.check((:'kept_open'::jsonb ->> 'closed')::integer = 0, 'over 500 open leads come in one list, and a lead still open stays');
select cfg.check((select status = 'active' and custom_fields ->> 'source_id' = 'cf:C900' and custom_fields ->> 'cf_id' = 'C900' and sms_opt_out_at is not null
                    from public.clients where id = :'dee'), 'a prospect who became a customer is the same client, active, and their opt-out stays');
select cfg.check((select count(*) = 1 from public.quotes where company_id = :'co' and source_id = 'cf:est:C900:2026-09-22' and client_id = :'dee'), 'their quote follows the new CF ID');
select cfg.check((:'closed'::jsonb ->> 'closed')::integer = 1 and (select status = 'archived' from public.requests where source_id = 'ghl:opp:o1' and company_id = :'co'), 'a lead whose deal is no longer open is archived');

\o
\echo 'GoHighLevel deals as quotes (202612010004001_ghl_deal_quotes.sql)'
\o /dev/null

begin;
set local role service_role;
:as_server;
-- A lead only GHL has.
select public.import_cf_ghl(:'co', 'clients', jsonb_build_array(
  jsonb_build_object('source_id', 'ghl:ghlFay', 'display_name', 'Fay Newlead', 'phone', '+14045550108', 'status', 'lead',
    'custom', jsonb_build_object('ghl_contact_id', 'ghlFay'))
));
commit;
select id as fay from public.clients where company_id = :'co' and custom_fields ->> 'source_id' = 'ghl:ghlFay' \gset

begin;
set local role service_role;
:as_server;
select public.import_cf_ghl(:'co', 'quotes', jsonb_build_array(
  jsonb_build_object('source_id', 'ghl:deal:dWon', 'client_id', :'fay', 'title', 'Fay Newlead', 'status', 'approved', 'cf_status', null,
    'brand', 'washing', 'created_on', '2026-06-01', 'pipeline_stage', null,
    'lines', jsonb_build_array(jsonb_build_object('name', 'GoHighLevel deal', 'quantity', 1, 'unit_price', 1234.5))),
  jsonb_build_object('source_id', 'ghl:deal:dSent', 'client_id', :'ada', 'title', 'Ada Example', 'status', 'sent',
    'brand', 'lights', 'created_on', '2026-11-20', 'pipeline_stage', 'quote_sent',
    'lines', jsonb_build_array(jsonb_build_object('name', 'GoHighLevel deal', 'quantity', 1, 'unit_price', 0)))
)) as deals_in \gset
-- The same won deal again: nothing changes.
select public.import_cf_ghl(:'co', 'quotes', jsonb_build_array(
  jsonb_build_object('source_id', 'ghl:deal:dWon', 'client_id', :'fay', 'title', 'Fay Newlead', 'status', 'approved', 'cf_status', null,
    'brand', 'washing', 'created_on', '2026-06-01', 'pipeline_stage', null,
    'lines', jsonb_build_array(jsonb_build_object('name', 'GoHighLevel deal', 'quantity', 1, 'unit_price', 1234.5)))
)) as deal_again \gset
commit;

select id as deal_won from public.quotes where company_id = :'co' and source_id = 'ghl:deal:dWon' \gset
select id as deal_sent from public.quotes where company_id = :'co' and source_id = 'ghl:deal:dSent' \gset
select cfg.check((select count(*) = 0 from jsonb_array_elements(:'deals_in'::jsonb) e where e ? 'error'), 'a GHL deal comes in for a client that came from GHL');
select cfg.check((select status = 'approved' and total = 1234.5 and brand = 'washing' and client_id = :'fay' and not custom_fields ? 'cf_status'
                    and (created_at at time zone 'America/New_York')::date = '2026-06-01'
                    and (sent_at at time zone 'America/New_York')::date = '2026-06-01'
                    and (approved_at at time zone 'America/New_York')::date = '2026-06-01'
                    from public.quotes where id = :'deal_won'), 'a won deal is an approved quote worth the deal''s value, started, sent and approved the day GHL made it');
select cfg.check((select count(*) = 1 from public.quote_line_items where quote_id = :'deal_won' and name = 'GoHighLevel deal' and quantity = 1 and unit_price = 1234.5),
                 'with one line for the deal');
select cfg.check((select status = 'sent' and total = 0 and pipeline_stage = 'quote_sent' and approved_at is null from public.quotes where id = :'deal_sent'),
                 'a deal in Quote Sent is a sent quote, at $0 when it has no value');
select cfg.check((select (e -> 'new')::boolean = false and (e -> 'changed')::boolean = false from jsonb_array_elements(:'deal_again'::jsonb) e), 'the same deal again changes nothing');
select cfg.check((select count(*) = 0 from public.notifications where company_id = :'co' and kind in ('quote', 'request'))
                 and (select count(*) = 0 from public.quote_alerts where company_id = :'co'), 'and nobody is told about the deals: no quote alert, no notice');
select cfg.check((select public.quote_send_problem(:'deal_sent')) like '%GoHighLevel history%', 'a deal''s quote can''t be sent');
select cfg.check((select public.quote_send_problem(:'deal_won')) like '%GoHighLevel history%', 'not even a won one');

\o
\echo 'Only the server'
\o /dev/null

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "cf610000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select cfg.expect_error(format('select public.import_cf_ghl(%L, %L, %L::jsonb)', :'co', 'clients', '[]'), 'not even the owner calls it directly');
select cfg.expect_error('select key_hash from public.import_keys', 'nor reads an import key''s hash');
select cfg.expect_error(format('update public.quotes set status = %L where id = %L', 'sent', :'roof'), 'nor changes how a CF quote stands');
select cfg.expect_error(format('update public.quotes set status = %L where id = %L', 'lost', :'deal_won'), 'nor how a GHL deal''s quote stands');
select cfg.expect_error(format('update public.quotes set status = %L where id = %L', 'approved', :'deal_sent'), 'nor approves a sent one');
commit;
begin;
set local role service_role;
:as_server;
-- As the Client Hub's approve or decline would, outside the import.
select cfg.expect_error(format('update public.quotes set status = %L where id = %L', 'lost', :'roof'), 'nor does the server, outside the import');
select cfg.expect_error(format('update public.quotes set status = %L where id = %L', 'approved', :'deal_sent'), 'nor answers a GHL deal''s quote outside the import');
commit;
select cfg.check((select status = 'approved' from public.quotes where id = :'deal_won') and (select status = 'sent' from public.quotes where id = :'deal_sent'),
                 'the deals'' quotes stand as GHL has them');
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "cf610000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
update public.quotes set status = 'archived' where id = :'roof';
commit;
select cfg.check((select status = 'archived' from public.quotes where id = :'roof'), 'the office can still archive a CF quote');
begin;
set local role service_role;
:as_server;
select cfg.expect_error(format('select public.import_cf_ghl(%L, %L, %L::jsonb)', :'co', 'invoices', '[]'), 'it brings in only clients, quotes, jobs and requests');
select cfg.expect_error(format('select public.import_cf_ghl(%L, %L, %L::jsonb)', :'co', 'clients', '[{"source_id": "jobber:1"}]'), 'each row says it came from CF or GHL');
commit;

\o
\echo 'A deal GoHighLevel no longer has'
\o /dev/null

-- The office archives the sent deal's quote itself; then a night when GHL has only the won deal, and
-- one when it has the won deal no more; then the night it's back.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "cf610000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
update public.quotes set status = 'archived' where id = :'deal_sent';
commit;
begin;
set local role service_role;
:as_server;
select public.import_cf_ghl(:'co', 'close_deals', '["ghl:deal:dWon"]'::jsonb) as kept_all \gset
select public.import_cf_ghl(:'co', 'close_deals', '[]'::jsonb) as closed_won \gset
commit;
select cfg.check((:'kept_all'::jsonb ->> 'closed')::int = 0, 'a deal GHL still has keeps its quote');
select cfg.check((:'closed_won'::jsonb ->> 'closed')::int = 1, 'one GHL no longer has is archived');
select cfg.check((select status = 'archived' and custom_fields ? 'gone_from_ghl' from public.quotes where id = :'deal_won'), 'the won deal''s quote is archived, marked as gone from GHL');
select cfg.check((select status = 'archived' and not custom_fields ? 'gone_from_ghl' from public.quotes where id = :'deal_sent'), 'the one the office archived is left as they left it');
select cfg.check((select count(*) = 0 from public.quotes where company_id = :'co' and starts_with(source_id, 'cf:') and custom_fields ? 'gone_from_ghl'), 'CF quotes are left alone');
begin;
set local role service_role;
:as_server;
select public.import_cf_ghl(:'co', 'quotes', jsonb_build_array(
  jsonb_build_object('source_id', 'ghl:deal:dWon', 'client_id', :'fay', 'title', 'Fay Newlead', 'status', 'approved', 'cf_status', null,
    'brand', 'washing', 'created_on', '2026-06-01', 'pipeline_stage', null,
    'lines', jsonb_build_array(jsonb_build_object('name', 'GoHighLevel deal', 'quantity', 1, 'unit_price', 1234.5))),
  jsonb_build_object('source_id', 'ghl:deal:dSent', 'client_id', :'ada', 'title', 'Ada Example', 'status', 'sent',
    'brand', 'lights', 'created_on', '2026-11-20', 'pipeline_stage', 'quote_sent',
    'lines', jsonb_build_array(jsonb_build_object('name', 'GoHighLevel deal', 'quantity', 1, 'unit_price', 0)))
)) as deal_back \gset
commit;
select cfg.check((select status = 'approved' and not custom_fields ? 'gone_from_ghl' and total = 1234.5
                    and (approved_at at time zone 'America/New_York')::date = '2026-06-01' from public.quotes where id = :'deal_won'),
                 'when GHL has the deal again its quote comes back as GHL has it');
select cfg.check((select status = 'archived' from public.quotes where id = :'deal_sent'), 'the office''s archived one stays archived');
select cfg.check((select count(*) = 0 from public.notifications where company_id = :'co' and kind in ('quote', 'request'))
                 and (select count(*) = 0 from public.quote_alerts where company_id = :'co'), 'and still nobody is told');

\o
\echo 'A lead moved on the sales board keeps its stage'
\o /dev/null

-- 202612010014001_import_keeps_app_lead_stage.sql: a GHL lead follows GHL's stage each night until
-- someone moves it here; from then on the import leaves the stage alone (and still brings its details).
begin;
set local role service_role;
:as_server;
select public.import_cf_ghl(:'co', 'requests', jsonb_build_array(
  jsonb_build_object('source_id', 'ghl:opp:o2', 'client_id', :'dee', 'title', 'Washing lead', 'details', 'From GoHighLevel: Inbound Lead.', 'brand', 'washing', 'stage', 'inbound', 'created_on', '2026-11-21')));
select public.import_cf_ghl(:'co', 'requests', jsonb_build_array(
  jsonb_build_object('source_id', 'ghl:opp:o2', 'client_id', :'dee', 'title', 'Washing lead', 'details', 'From GoHighLevel: Hot Inbound Lead.', 'brand', 'washing', 'stage', 'hot', 'created_on', '2026-11-21')));
commit;
select cfg.check((select stage = 'hot' and not stage_set_here from public.requests where company_id = :'co' and source_id = 'ghl:opp:o2'),
                 'a lead nobody moved here still follows GHL''s stage');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "cf610000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
update public.requests set stage = 'reached_out' where company_id = :'co' and source_id = 'ghl:opp:o2';
commit;
select cfg.check((select stage = 'reached_out' and stage_set_here from public.requests where company_id = :'co' and source_id = 'ghl:opp:o2'),
                 'moving it on the board marks the stage as set here');

begin;
set local role service_role;
:as_server;
select public.import_cf_ghl(:'co', 'requests', jsonb_build_array(
  jsonb_build_object('source_id', 'ghl:opp:o2', 'client_id', :'dee', 'title', 'Washing lead', 'details', 'From GoHighLevel: Estimate booked.', 'brand', 'washing', 'stage', 'estimate_booked', 'created_on', '2026-11-21')));
commit;
select cfg.check((select stage = 'reached_out' and details = 'From GoHighLevel: Estimate booked.' from public.requests where company_id = :'co' and source_id = 'ghl:opp:o2'),
                 'the next import keeps the stage the office chose and still brings GHL''s details');

-- GHL moving only the stage of a lead the office already moved: nothing to write, so not "changed".
begin;
set local role service_role;
:as_server;
select (public.import_cf_ghl(:'co', 'requests', jsonb_build_array(
  jsonb_build_object('source_id', 'ghl:opp:o2', 'client_id', :'dee', 'title', 'Washing lead', 'details', 'From GoHighLevel: Estimate booked.', 'brand', 'washing', 'stage', 'remote_quote', 'created_on', '2026-11-21'))) -> 0 ->> 'changed')::boolean as stage_only_changed \gset
commit;
select cfg.check(not :'stage_only_changed'::boolean and (select stage = 'reached_out' from public.requests where company_id = :'co' and source_id = 'ghl:opp:o2'),
                 'GHL moving only the stage of a lead moved here writes nothing');

-- The office moves it to the lights board; GHL still says washing: it stays lights.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "cf610000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
update public.requests set brand = 'lights' where company_id = :'co' and source_id = 'ghl:opp:o2';
commit;
begin;
set local role service_role;
:as_server;
select public.import_cf_ghl(:'co', 'requests', jsonb_build_array(
  jsonb_build_object('source_id', 'ghl:opp:o2', 'client_id', :'dee', 'title', 'Washing lead', 'details', 'From GoHighLevel: Estimate booked.', 'brand', 'washing', 'stage', 'remote_quote', 'created_on', '2026-11-21')));
commit;
select cfg.check((select brand = 'lights' and brand_set_here from public.requests where company_id = :'co' and source_id = 'ghl:opp:o2'),
                 'a brand chosen here is kept too');

-- "Auto" (no stage) hands the stage back to GHL.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "cf610000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
update public.requests set stage = null where company_id = :'co' and source_id = 'ghl:opp:o2';
commit;
begin;
set local role service_role;
:as_server;
select public.import_cf_ghl(:'co', 'requests', jsonb_build_array(
  jsonb_build_object('source_id', 'ghl:opp:o2', 'client_id', :'dee', 'title', 'Washing lead', 'details', 'From GoHighLevel: Estimate booked.', 'brand', 'washing', 'stage', 'remote_quote', 'created_on', '2026-11-21')));
commit;
select cfg.check((select stage = 'remote_quote' and not stage_set_here from public.requests where company_id = :'co' and source_id = 'ghl:opp:o2'),
                 'choosing Auto for the stage lets GHL set it again');
