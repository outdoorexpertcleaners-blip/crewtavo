-- Database tests for review bonuses (202612010007001_review_credits.sql): the office logs a review
-- and says who earned it, everyone on the team reads the credits (the crew counts their own week),
-- only team members can be credited, a credit carries its review's day (and moves with it), the
-- home page's review_board shows both kinds with a Google reviewer matched to the one customer of
-- that name, and nobody outside the business sees or changes any of it. Every name here is made up.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema trc;
grant usage on schema trc to anon, authenticated, service_role;
create function trc.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function trc.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
create function trc.changed(p_sql text) returns integer language plpgsql as $$
declare n integer;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return n;
end $$;
grant execute on all functions in schema trc to anon, authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('e8000000-0000-0000-0000-000000000001', 'owner@reviews.test', '{"full_name": "Rae Owner"}'),
  ('e8000000-0000-0000-0000-000000000002', 'office@reviews.test', '{"full_name": "Oz Office"}'),
  ('e8000000-0000-0000-0000-000000000003', 'estimator@reviews.test', '{"full_name": "Eve Estimator"}'),
  ('e8000000-0000-0000-0000-000000000004', 'mike@reviews.test', '{"full_name": "Mike Crew"}'),
  ('e8000000-0000-0000-0000-000000000005', 'jose@reviews.test', '{"full_name": "Jose Crew"}'),
  ('e8000000-0000-0000-0000-000000000006', 'other@reviews.test', '{"full_name": "Ott Other"}'),
  ('e8000000-0000-0000-0000-000000000007', 'sub@reviews.test', '{"full_name": "Sam Sub"}'),
  ('e8000000-0000-0000-0000-000000000008', 'left@reviews.test', '{"full_name": "Lee Left"}');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "e8000000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Review Wash', 'general', 'America/New_York') as co \gset
insert into public.memberships (company_id, user_id, role) values
  (:'co', 'e8000000-0000-0000-0000-000000000002', 'office'),
  (:'co', 'e8000000-0000-0000-0000-000000000003', 'estimator'),
  (:'co', 'e8000000-0000-0000-0000-000000000004', 'field_crew'),
  (:'co', 'e8000000-0000-0000-0000-000000000005', 'field_crew'),
  (:'co', 'e8000000-0000-0000-0000-000000000008', 'field_crew');
insert into public.clients (company_id, display_name) values (:'co', 'Ann Ray') returning id as ann \gset
insert into public.clients (company_id, display_name) values (:'co', 'Bo Fox'), (:'co', 'bo  fox');
commit;

-- A subcontractor's sign-in and someone who has left (set up directly, as the database itself).
insert into public.subcontractors (id, company_id, name) values ('e8000000-0000-0000-0000-0000000000c1', :'co', 'Sam''s Gutters');
insert into public.memberships (company_id, user_id, role, subcontractor_id) values (:'co', 'e8000000-0000-0000-0000-000000000007', 'subcontractor', 'e8000000-0000-0000-0000-0000000000c1');
update public.memberships set active = false where company_id = :'co' and user_id = 'e8000000-0000-0000-0000-000000000008';

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "e8000000-0000-0000-0000-000000000006", "role": "authenticated"}', true);
select public.create_company('Other Wash', 'general', 'America/New_York') as other \gset
commit;

-- Google reviews, as the server writes them: Ann's (by name), the Fox's (two customers of that name), an anonymous one, one deleted.
insert into public.reviews (company_id, location_id, review_id, external_name, reviewer_name, rating, comment, posted_at, google_updated_at) values
  (:'co', 'locations/1', 'g1', 'accounts/1/locations/1/reviews/g1', 'ANN  ray', 5, 'Spotless driveway', '2026-12-02T03:30:00Z', now())
  returning id as g_ann \gset
insert into public.reviews (company_id, location_id, review_id, external_name, reviewer_name, rating, posted_at, google_updated_at) values
  (:'co', 'locations/1', 'g2', 'accounts/1/locations/1/reviews/g2', 'Bo Fox', 4, '2026-12-03T15:00:00Z', now()) returning id as g_fox \gset
insert into public.reviews (company_id, location_id, review_id, external_name, reviewer_name, reviewer_anonymous, rating, posted_at, google_updated_at) values
  (:'co', 'locations/1', 'g3', 'accounts/1/locations/1/reviews/g3', 'Ann Ray', true, 5, '2026-12-03T15:00:00Z', now());
insert into public.reviews (company_id, location_id, review_id, external_name, reviewer_name, rating, posted_at, google_updated_at, deleted_at) values
  (:'co', 'locations/1', 'g4', 'accounts/1/locations/1/reviews/g4', 'Gone Person', 1, '2026-12-03T15:00:00Z', now(), now());

-- ===== The office logs a review and says who earned it =========================================
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "e8000000-0000-0000-0000-000000000002", "role": "authenticated"}', true);
insert into public.logged_reviews (company_id, reviewed_on, rating, client_id, reviewer_name, comment, source, created_by)
  values (:'co', '2026-12-01', 5, :'ann', 'Ann Ray', 'Great crew', 'facebook', 'e8000000-0000-0000-0000-000000000001') returning id as logged \gset
select trc.check((select created_by = 'e8000000-0000-0000-0000-000000000002' from public.logged_reviews where id = :'logged'), 'the office logs a review, stamped as theirs');
select trc.expect_error(format('insert into public.logged_reviews (company_id, reviewed_on, rating, reviewer_name) values (%L, %L, 6, %L)', :'co', '2026-12-01', 'X'), 'stars are 1 to 5');
select trc.expect_error(format('insert into public.logged_reviews (company_id, reviewed_on, rating, reviewer_name, source) values (%L, %L, 5, %L, %L)', :'co', '2026-12-01', 'X', 'yelp'), 'from Google, Facebook or Other');
select trc.expect_error(format('insert into public.logged_reviews (company_id, reviewed_on, rating, reviewer_name) values (%L, %L, 5, %L)', :'co', '2026-12-01', '  '), 'with a reviewer''s name');
select trc.check(public.set_review_credits(:'co', 'logged', :'logged', array['e8000000-0000-0000-0000-000000000004', 'e8000000-0000-0000-0000-000000000005']::uuid[]) = 2, 'and credits Mike and Jose');
select trc.check((select count(*) from public.review_credits where logged_review_id = :'logged' and reviewed_on = '2026-12-01' and not auto) = 2, 'each credit carries the review''s day');
select trc.check(public.set_review_credits(:'co', 'logged', :'logged', array['e8000000-0000-0000-0000-000000000004']::uuid[]) = 1, 'then changes it to Mike alone');
select trc.check((select array_agg(user_id) from public.review_credits where logged_review_id = :'logged') = array['e8000000-0000-0000-0000-000000000004']::uuid[], 'and Jose''s credit is gone');
select trc.expect_error(format('select public.set_review_credits(%L, %L, %L, array[%L]::uuid[])', :'co', 'logged', :'logged', 'e8000000-0000-0000-0000-000000000006'), 'someone not on the team can''t be credited');
select trc.expect_error(format('select public.set_review_credits(%L, %L, %L, array[%L]::uuid[])', :'co', 'logged', :'logged', 'e8000000-0000-0000-0000-000000000007'), 'nor a subcontractor');
select trc.expect_error(format('select public.set_review_credits(%L, %L, %L, array[%L]::uuid[])', :'co', 'logged', :'logged', 'e8000000-0000-0000-0000-000000000008'), 'nor someone who has left');
select trc.check(public.set_review_credits(:'co', 'google', :'g_fox', array['e8000000-0000-0000-0000-000000000005']::uuid[]) = 1, 'a Google review is credited the same way');
select trc.check((select state from public.review_credit_checks where google_review_id = :'g_fox') = 'hand', 'and the server won''t guess over it');
select trc.check((select reviewed_on from public.review_credits where google_review_id = :'g_fox') = '2026-12-03', 'dated by when it was posted, in Georgia');
update public.logged_reviews set reviewed_on = '2026-11-30' where id = :'logged';
select trc.check((select reviewed_on from public.review_credits where logged_review_id = :'logged') = '2026-11-30', 'moving a review''s day moves its credits');
commit;

-- ===== The home page's board ===================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "e8000000-0000-0000-0000-000000000003", "role": "authenticated"}', true);
-- An estimator has no Marketing area: Marketing → Reviews is closed to them, the board isn't.
select trc.check((select count(*) from public.review_board(:'co', '2026-11-30', '2026-12-06')) = 4, 'an estimator sees both kinds this week, but not the deleted one');
select trc.check((select reviewed_on = '2026-12-01' and client_id = :'ann' from public.review_board(:'co', '2026-11-30', '2026-12-06') where id = :'g_ann'), 'Ann''s Google review is Tuesday night in Georgia, and is matched to her by name');
select trc.check((select client_id is null from public.review_board(:'co', '2026-11-30', '2026-12-06') where id = :'g_fox'), 'two customers of the same name: no match');
select trc.check((select reviewer is null and client_id is null from public.review_board(:'co', '2026-11-30', '2026-12-06') where kind = 'google' and rating = 5 and id <> :'g_ann'), 'an anonymous reviewer is nobody');
select trc.check((select credited = array['e8000000-0000-0000-0000-000000000004']::uuid[] and source = 'facebook' from public.review_board(:'co', '2026-11-30', '2026-12-06') where kind = 'logged'), 'the logged one shows who earned it');
select trc.expect_error(format('select * from public.review_board(%L, %L, %L)', :'co', '2026-01-01', '2026-12-31'), 'at most 120 days at a time');
select trc.expect_error(format('select public.set_review_credits(%L, %L, %L, %L::uuid[])', :'co', 'google', :'g_ann', '{}'), 'an estimator can''t change who earned one');
select trc.expect_error(format('insert into public.logged_reviews (company_id, reviewed_on, rating, reviewer_name) values (%L, %L, 5, %L)', :'co', '2026-12-01', 'X'), 'or log one');
commit;

-- ===== The crew ================================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "e8000000-0000-0000-0000-000000000004", "role": "authenticated"}', true);
select trc.check((select count(*) from public.review_credits where user_id = 'e8000000-0000-0000-0000-000000000004' and reviewed_on between '2026-11-30' and '2026-12-06') = 1, 'Mike counts his own reviews this week');
select trc.check((select count(*) from public.logged_reviews) = 1, 'and reads the logged reviews');
select trc.expect_error(format('select * from public.review_board(%L, %L, %L)', :'co', '2026-11-30', '2026-12-06'), 'but not the office''s board');
select trc.check(trc.changed(format('delete from public.review_credits where company_id = %L', :'co')) = 0, 'and can''t take credits away');
select trc.expect_error(format('insert into public.review_credits (company_id, logged_review_id, user_id) values (%L, %L, %L)', :'co', :'logged', 'e8000000-0000-0000-0000-000000000004'), 'or give himself one');
select trc.expect_error(format('select public.set_review_credits(%L, %L, %L, array[%L]::uuid[])', :'co', 'logged', :'logged', 'e8000000-0000-0000-0000-000000000004'), 'not even through the function');
select trc.expect_error(format('insert into public.review_credit_checks (google_review_id, company_id, state) values (%L, %L, %L)', :'g_ann', :'co', 'none'), 'and the server''s notes are the server''s');
commit;

-- ===== Outsiders ===============================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "e8000000-0000-0000-0000-000000000006", "role": "authenticated"}', true);
select trc.check((select count(*) from public.logged_reviews) = 0 and (select count(*) from public.review_credits) = 0, 'another business''s owner sees none of it');
select trc.expect_error(format('select * from public.review_board(%L, %L, %L)', :'co', '2026-11-30', '2026-12-06'), 'or its board');
select trc.expect_error(format('select public.set_review_credits(%L, %L, %L, %L::uuid[])', :'co', 'logged', :'logged', '{}'), 'and can''t change who earned a review');
select trc.expect_error(format('insert into public.logged_reviews (company_id, reviewed_on, rating, reviewer_name) values (%L, %L, 5, %L)', :'co', '2026-12-01', 'X'), 'or log one there');
commit;

set role anon;
select trc.expect_error('select * from public.logged_reviews', 'a visitor can''t read logged reviews');
select trc.expect_error('select * from public.review_credits', 'or who earned them');
reset role;

-- A review removed takes its credits with it.
delete from public.logged_reviews where id = :'logged';
select trc.check((select count(*) from public.review_credits where logged_review_id = :'logged') = 0, 'deleting a review deletes its credits');

-- A Google review deleted on Google takes its credits with it, so nobody's own count still has it.
update public.reviews set deleted_at = now() where id = :'g_fox';
select trc.check((select count(*) from public.review_credits where google_review_id = :'g_fox') = 0, 'a review deleted on Google loses its credits');
