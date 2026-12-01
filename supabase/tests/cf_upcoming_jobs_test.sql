-- Database tests for 202612010012001_cf_upcoming_jobs.sql: Customer Factor's upcoming jobs come in
-- quietly as active one-off jobs with one visit on their day at no set time; a second night keeps
-- them as CF has them, moves one CF moved, calls off one CF no longer has (and brings it back if it
-- returns); once CF has it done, the day's finished job takes it over (made again when untouched,
-- only renamed when the office worked on it), so it's never there twice; a prospect who became a
-- customer takes them along; and no day-before reminder is due for them. Every person and number
-- here is made up.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema cfu;
grant usage on schema cfu to authenticated, service_role;
create function cfu.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
-- A time zone where it's noon right now, so reminders are due whatever time the test runs.
create function cfu.zone_at_noon() returns text language sql as $$
  with o as (select case when 12 - extract(hour from now() at time zone 'UTC')::integer < -12 then 12 - extract(hour from now() at time zone 'UTC')::integer + 24
                         else 12 - extract(hour from now() at time zone 'UTC')::integer end as hours)
  select case when hours = 0 then 'UTC' when hours > 0 then 'Etc/GMT-' || hours else 'Etc/GMT+' || abs(hours) end from o
$$;
grant execute on all functions in schema cfu to authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('cf620000-0000-0000-0000-000000000001', 'owner@upcoming-wash.test', '{"full_name": "Uma Owner"}');
select cfu.zone_at_noon() as noon \gset

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "cf620000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Upcoming Wash', 'general', :'noon') as co \gset
commit;
select private.company_today(:'co') as today \gset
-- Every rule on, the day-before reminder included: still nothing may come of the import.
update public.automation_rules set enabled = true where company_id = :'co';

\set as_server 'select set_config(''request.jwt.claims'', ''{"role": "service_role"}'', true)'

begin;
set local role service_role;
:as_server;
select public.import_cf_ghl(:'co', 'clients', jsonb_build_array(
  jsonb_build_object('source_id', 'cf:C700', 'display_name', 'Ula Upcoming', 'phone', '+14045550170', 'email', 'ula@example.com', 'status', 'active',
    'custom', jsonb_build_object('cf_id', 'C700'), 'property', jsonb_build_object('line1', '70 Test Way', 'city', 'Milton', 'region', 'GA', 'postal_code', '30004')),
  jsonb_build_object('source_id', 'cf:P701', 'display_name', 'Pat Prospect', 'phone', '+14045550171', 'status', 'lead', 'custom', jsonb_build_object('cf_id', 'P701'))
));
commit;
select id as ula from public.clients where company_id = :'co' and custom_fields ->> 'source_id' = 'cf:C700' \gset
select id as pat from public.clients where company_id = :'co' and custom_fields ->> 'source_id' = 'cf:P701' \gset

-- Ula has jobs tomorrow, in three days and in five; Pat (still a prospect in CF) in four.
select (:'today'::date + 1)::text as d1, (:'today'::date + 3)::text as d3, (:'today'::date + 4)::text as d4, (:'today'::date + 5)::text as d5, (:'today'::date + 6)::text as d6 \gset

\o
\echo 'Upcoming jobs come in'
\o /dev/null
begin;
set local role service_role;
:as_server;
select public.import_cf_ghl(:'co', 'upcoming_jobs', jsonb_build_array(
  jsonb_build_object('source_id', 'cf:upjob:C700:' || :'d1', 'client_id', :'ula', 'title', 'House Washing', 'brand', 'washing', 'scheduled_on', :'d1',
    'lines', jsonb_build_array(jsonb_build_object('name', 'House Washing', 'description', 'All sides', 'quantity', 1, 'unit_price', 450))),
  jsonb_build_object('source_id', 'cf:upjob:C700:' || :'d3', 'client_id', :'ula', 'title', 'Roof Cleaning', 'brand', 'washing', 'scheduled_on', :'d3',
    'lines', jsonb_build_array(jsonb_build_object('name', 'Roof Cleaning', 'quantity', 1, 'unit_price', 900))),
  jsonb_build_object('source_id', 'cf:upjob:C700:' || :'d5', 'client_id', :'ula', 'title', 'Deck Cleaning', 'brand', 'washing', 'scheduled_on', :'d5',
    'lines', jsonb_build_array(jsonb_build_object('name', 'Deck Cleaning', 'quantity', 1, 'unit_price', 300))),
  jsonb_build_object('source_id', 'cf:upjob:P701:' || :'d4', 'client_id', :'pat', 'title', 'Driveway Cleaning', 'brand', 'washing', 'scheduled_on', :'d4',
    'lines', jsonb_build_array(jsonb_build_object('name', 'Driveway Cleaning', 'quantity', 1, 'unit_price', 200)))
)) as first_night \gset
commit;

select id as tomorrow_job from public.jobs where company_id = :'co' and source_id = 'cf:upjob:C700:' || :'d1' \gset
select id as roof_job from public.jobs where company_id = :'co' and source_id = 'cf:upjob:C700:' || :'d3' \gset
select id as deck_job from public.jobs where company_id = :'co' and source_id = 'cf:upjob:C700:' || :'d5' \gset
select id as tomorrow_visit from public.visits where job_id = :'tomorrow_job' \gset
select cfu.check((select bool_and((x ->> 'new')::boolean) and count(*) = 4 from jsonb_array_elements(:'first_night'::jsonb) x), 'each comes in new');
select cfu.check((select status = 'active' and kind = 'one_off' and property_id is not null from public.jobs where id = :'tomorrow_job')
                 and (select sum(quantity * unit_price) = 450 from public.job_line_items where job_id = :'tomorrow_job'), 'an upcoming job is an active one-off job with its lines, at the client''s property');
select cfu.check((select count(*) = 1 and bool_and(status = 'scheduled' and scheduled_on = :'d1'::date and starts_at is null) from public.visits where job_id = :'tomorrow_job'),
                 'with one visit on the schedule that day, at no set time');
select cfu.check((select count(*) = 0 from public.activity where company_id = :'co' and subject_type in ('job', 'visit')), 'quietly: no activity, so no "visit booked" and no automations');
select cfu.check((select count(*) = 0 from public.automation_runs where company_id = :'co'), 'and no automation runs');
select cfu.check((select count(*) = 0 from public.outbox where company_id = :'co' and topic = 'calendar.visit'), 'and nothing for the calendar');

\o
\echo 'No reminders for them'
\o /dev/null
-- One of the app's own jobs tomorrow too, to show reminders still go for those.
insert into public.jobs (company_id, client_id, title) values (:'co', :'ula', 'App job') returning id as app_job \gset
insert into public.visits (company_id, job_id, title, scheduled_on) values (:'co', :'app_job', 'App visit', :'d1'::date) returning id as app_visit \gset
set role service_role;
select public.emit_visit_reminders();
reset role;
select cfu.check((select count(*) = 0 from public.activity where subject_id = :'tomorrow_visit' and verb = 'visit.reminder'), 'a CF job''s visit tomorrow gets no day-before reminder');
select cfu.check((select count(*) = 1 from public.activity where subject_id = :'app_visit' and verb = 'visit.reminder'), 'the app''s own visit tomorrow still does');

\o
\echo 'The next night'
\o /dev/null
-- CF moved the roof job from day 3 to day 6, changed tomorrow's price, called off the deck job, and
-- Pat became customer C702. The office gave tomorrow's visit a time.
update public.visits set starts_at = (:'d1'::date + time '09:00') at time zone :'noon', ends_at = (:'d1'::date + time '10:00') at time zone :'noon' where id = :'tomorrow_visit';
begin;
set local role service_role;
:as_server;
select public.import_cf_ghl(:'co', 'clients', jsonb_build_array(
  jsonb_build_object('source_id', 'cf:C702', 'id', :'pat', 'display_name', 'Pat Prospect', 'phone', '+14045550171', 'status', 'active', 'custom', jsonb_build_object('cf_id', 'C702'))
));
select public.import_cf_ghl(:'co', 'upcoming_jobs', jsonb_build_array(
  jsonb_build_object('source_id', 'cf:upjob:C700:' || :'d1', 'client_id', :'ula', 'title', 'House Washing', 'brand', 'washing', 'scheduled_on', :'d1',
    'lines', jsonb_build_array(jsonb_build_object('name', 'House Washing', 'description', 'All sides', 'quantity', 1, 'unit_price', 500))),
  jsonb_build_object('source_id', 'cf:upjob:C700:' || :'d6', 'moved_from', 'cf:upjob:C700:' || :'d3', 'client_id', :'ula', 'title', 'Roof Cleaning', 'brand', 'washing', 'scheduled_on', :'d6',
    'lines', jsonb_build_array(jsonb_build_object('name', 'Roof Cleaning', 'quantity', 1, 'unit_price', 900))),
  jsonb_build_object('source_id', 'cf:upjob:C702:' || :'d4', 'client_id', :'pat', 'title', 'Driveway Cleaning', 'brand', 'washing', 'scheduled_on', :'d4',
    'lines', jsonb_build_array(jsonb_build_object('name', 'Driveway Cleaning', 'quantity', 1, 'unit_price', 200)))
)) as second_night \gset
select public.import_cf_ghl(:'co', 'close_upcoming',
  jsonb_build_array('cf:upjob:C700:' || :'d1', 'cf:upjob:C700:' || :'d6', 'cf:upjob:C702:' || :'d4')) as closed \gset
commit;
select cfu.check((select sum(quantity * unit_price) = 500 from public.job_line_items where job_id = :'tomorrow_job'), 'a job still there is kept as CF has it (its new price)');
select cfu.check((select starts_at is not null from public.visits where id = :'tomorrow_visit'), 'and the time the office gave it, on the same day, stays');
select cfu.check((select source_id = 'cf:upjob:C700:' || :'d6' from public.jobs where id = :'roof_job'), 'a job CF moved is the same job here, under its new day');
select cfu.check((select count(*) = 1 and bool_and(scheduled_on = :'d6'::date and status = 'scheduled') from public.visits where job_id = :'roof_job'), 'and its visit moved to that day');
select cfu.check((select count(*) = 0 from public.jobs where company_id = :'co' and source_id = 'cf:upjob:C700:' || :'d3'), 'with nothing left under the old day');
select cfu.check((select count(*) = 1 from public.jobs where company_id = :'co' and client_id = :'pat' and starts_with(source_id, 'cf:upjob:')), 'a prospect who became a customer has their upcoming job once');
select cfu.check((select count(*) = 1 from public.jobs where company_id = :'co' and source_id = 'cf:upjob:C702:' || :'d4'), 'under their customer ID');
select cfu.check((:'closed'::jsonb ->> 'closed')::int = 1, 'one CF no longer has is called off');
select cfu.check((select status = 'archived' and custom_fields ? 'gone_from_cf' from public.jobs where id = :'deck_job'), 'its job archived, marked gone from CF');
select cfu.check((select bool_and(status = 'cancelled') from public.visits where job_id = :'deck_job'), 'and its visit cancelled');
select cfu.check((select count(*) = 0 from public.activity where company_id = :'co' and subject_type in ('job', 'visit') and verb <> 'visit.reminder'), 'all of it quietly');

\o
\echo 'Back in CF, and run twice'
\o /dev/null
begin;
set local role service_role;
:as_server;
select public.import_cf_ghl(:'co', 'upcoming_jobs', jsonb_build_array(
  jsonb_build_object('source_id', 'cf:upjob:C700:' || :'d5', 'client_id', :'ula', 'title', 'Deck Cleaning', 'brand', 'washing', 'scheduled_on', :'d5',
    'lines', jsonb_build_array(jsonb_build_object('name', 'Deck Cleaning', 'quantity', 1, 'unit_price', 300)))
));
select public.import_cf_ghl(:'co', 'upcoming_jobs', jsonb_build_array(
  jsonb_build_object('source_id', 'cf:upjob:C700:' || :'d5', 'client_id', :'ula', 'title', 'Deck Cleaning', 'brand', 'washing', 'scheduled_on', :'d5',
    'lines', jsonb_build_array(jsonb_build_object('name', 'Deck Cleaning', 'quantity', 1, 'unit_price', 300)))
)) as again \gset
commit;
select cfu.check((select status = 'active' and not custom_fields ? 'gone_from_cf' from public.jobs where id = :'deck_job'), 'a job CF has again is back on');
select cfu.check((select bool_and(status = 'scheduled') from public.visits where job_id = :'deck_job'), 'with its visit back on the schedule');
select cfu.check((select not (x ->> 'new')::boolean and not (x ->> 'changed')::boolean from jsonb_array_elements(:'again'::jsonb) x), 'the same night twice changes nothing');
select cfu.check((select count(*) = 1 from public.jobs where company_id = :'co' and source_id = 'cf:upjob:C700:' || :'d5'), 'and adds nothing');

\o
\echo 'Done in CF'
\o /dev/null
-- What counts as "touched here": a photo on the job, or a note on its visit, keeps it from being made again.
select cfu.check(private.cf_upjob_untouched(:'deck_job'), 'an upcoming job as the import made it is untouched');
insert into public.attachments (company_id, owner_type, owner_id, path, file_name)
values (:'co', 'job', :'deck_job', :'co' || '/job/' || :'deck_job' || '/gate.jpg', 'gate.jpg') returning id as photo \gset
select cfu.check(not private.cf_upjob_untouched(:'deck_job'), 'a photo the office put on it counts');
delete from public.attachments where id = :'photo';
update public.visits set notes = 'Gate code 1234' where job_id = :'deck_job';
select cfu.check(not private.cf_upjob_untouched(:'deck_job'), 'and so does a note on its visit');
update public.visits set notes = null where job_id = :'deck_job';
select cfu.check(private.cf_upjob_untouched(:'deck_job'), 'taken off again, it''s untouched');

-- Its day passed and CF has it done: a past job row for that day. The deck job nobody touched here;
-- the roof job the office started in the app.
update public.visits set status = 'in_progress' where job_id = :'roof_job';
begin;
set local role service_role;
:as_server;
select public.import_cf_ghl(:'co', 'jobs', jsonb_build_array(
  jsonb_build_object('source_id', 'cf:job:C700:' || :'d5', 'client_id', :'ula', 'title', 'Deck Cleaning', 'done_on', :'d5', 'invoice_numbers', jsonb_build_array('1500'),
    'lines', jsonb_build_array(jsonb_build_object('name', 'Deck Cleaning', 'quantity', 1, 'unit_price', 300))),
  jsonb_build_object('source_id', 'cf:job:C700:' || :'d6', 'client_id', :'ula', 'title', 'Roof Cleaning', 'done_on', :'d6', 'invoice_numbers', jsonb_build_array('1501'),
    'lines', jsonb_build_array(jsonb_build_object('name', 'Roof Cleaning', 'quantity', 1, 'unit_price', 900)))
)) as done \gset
select public.import_cf_ghl(:'co', 'close_upcoming', jsonb_build_array('cf:upjob:C700:' || :'d1', 'cf:upjob:C702:' || :'d4')) as closed_after \gset
commit;
select cfu.check((select count(*) = 0 from public.jobs where id = :'deck_job'), 'an untouched upcoming job gives way to the day''s finished one');
select cfu.check((select count(*) = 1 and bool_and(status = 'completed') from public.jobs where company_id = :'co' and source_id = 'cf:job:C700:' || :'d5'), 'which comes in as done work, once');
select cfu.check((select count(*) = 0 from public.jobs where company_id = :'co' and source_id like 'cf:%' || :'d5' and id <> (select id from public.jobs where source_id = 'cf:job:C700:' || :'d5' and company_id = :'co')),
                 'with nothing left of the upcoming one');
select cfu.check((select source_id = 'cf:job:C700:' || :'d6' and custom_fields ->> 'cf_invoice' = '1501' from public.jobs where id = :'roof_job'), 'one the office worked on keeps their work and takes the finished job''s ID');
select cfu.check((select count(*) = 1 from public.jobs where company_id = :'co' and source_id = 'cf:job:C700:' || :'d6'), 'so it''s there once');
select cfu.check((select status = 'in_progress' from public.visits where job_id = :'roof_job'), 'as the office left it');
select cfu.check((:'closed_after'::jsonb ->> 'closed')::int = 0, 'and neither is called off afterwards');

\o
\echo 'Only the server'
\o /dev/null
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "cf620000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
do $$
begin
  perform public.import_cf_ghl((select id from public.companies where name = 'Upcoming Wash'), 'close_upcoming', '[]'::jsonb);
  raise exception 'FAIL: someone signed in called the import';
exception when insufficient_privilege then
  raise notice 'ok - someone signed in can''t call the import';
end $$;
rollback;
