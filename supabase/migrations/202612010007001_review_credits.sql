-- Review bonuses: who earned each review, for the home page's "Weekly reviews" card
-- (apps/web/src/features/home/glance/ReviewsCard.tsx), the crew's own home ("Your reviews this
-- week"), and the payroll read the office Mac makes with the nightly backup key
-- (GET /api/off-site/review-credits, apps/api/src/routes/backupKey.ts). The rules are in
-- packages/core/src/reviewCredits.ts.
--
--   logged_reviews          Reviews typed in on the home page ("Log a review"): the date, stars,
--                           the customer (optional), the reviewer's name, a few words, and where
--                           it was left (Google, Facebook or Other). For reviews the Google app
--                           doesn't bring in (it isn't connected, or the review is on Facebook).
--                           Everyone on the team reads them; owners, admins and the office write.
--
--   review_credits          "Who earned it": one row per person per review. A review is either a
--                           logged one or one the Google Business Profile app brought in
--                           (public.reviews, 20261031000300_google_reviews.sql), so a row points at
--                           exactly one of the two. reviewed_on is the review's own day in the
--                           company's time zone, copied here by the database (so the crew can count
--                           their own week without reading the reviews themselves). auto is true
--                           when the app guessed (the customer's latest job's crew), false when a
--                           person chose. Each person credited earns the whole bonus.
--                           Everyone on the team reads them; owners, admins and the office change
--                           them, a review at a time, with set_review_credits.
--
--   review_credit_checks    The Google reviews the server has already guessed the crew for, so it
--                           guesses once: a review someone then changes, or clears, stays as they
--                           left it. The server's alone (apps/api/src/services/reviewCredits.ts).
--
--   review_board(company, from, to)
--                           The reviews of both kinds in a range of days, with who earned each, for
--                           the home page card. For everyone on the office side (owners, admins,
--                           office and estimators), whether or not they have the Marketing area that
--                           Marketing → Reviews needs: Will wants the whole office to see the week's
--                           reviews. Google reviews only while the sync still sees them (the same
--                           29 days as reviews_fresh), and never one deleted on Google.
--
-- The bonus per review is companies.settings.review_bonus (Settings → Sales goals), $10 unless set.
-- supabase/tests/review_credits_test.sql covers this file.

-- ---------------------------------------------------------------------------------------------
-- Reviews typed in by hand
-- ---------------------------------------------------------------------------------------------

create table public.logged_reviews (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  reviewed_on date not null,
  rating smallint not null check (rating between 1 and 5),
  client_id uuid,
  reviewer_name text not null check (length(btrim(reviewer_name)) between 1 and 200),
  comment text check (length(comment) <= 2000),
  source text not null default 'google' check (source in ('google', 'facebook', 'other')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  foreign key (company_id, client_id) references public.clients (company_id, id) on delete set null (client_id)
);
comment on table public.logged_reviews is 'Reviews typed in on the home page (Log a review), for the weekly review bonus. Google reviews the Google app brings in are in public.reviews.';
create index logged_reviews_day_idx on public.logged_reviews (company_id, reviewed_on desc);
create index logged_reviews_client_idx on public.logged_reviews (client_id) where client_id is not null;
select private.add_touch_triggers(array['logged_reviews']);

-- Who typed it in is whoever is signed in, whatever the browser sent.
create function private.stamp_created_by() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.created_by := coalesce((select auth.uid()), new.created_by);
  return new;
end $$;
create trigger stamp_created_by before insert on public.logged_reviews for each row execute function private.stamp_created_by();

alter table public.logged_reviews enable row level security;
create policy logged_reviews_read on public.logged_reviews for select to authenticated
  using (private.is_member(company_id));
create policy logged_reviews_insert on public.logged_reviews for insert to authenticated
  with check (private.has_role(company_id, '{owner,admin,office}'));
create policy logged_reviews_update on public.logged_reviews for update to authenticated
  using (private.has_role(company_id, '{owner,admin,office}'))
  with check (private.has_role(company_id, '{owner,admin,office}'));
create policy logged_reviews_delete on public.logged_reviews for delete to authenticated
  using (private.has_role(company_id, '{owner,admin,office}'));
revoke all on public.logged_reviews from anon;
grant select, insert, update, delete on public.logged_reviews to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Who earned each review
-- ---------------------------------------------------------------------------------------------

create table public.review_credits (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  logged_review_id uuid,
  google_review_id uuid,
  user_id uuid not null references auth.users (id) on delete cascade,
  -- The review's day where the company is: set by review_credit_fill, whatever was sent.
  reviewed_on date not null default current_date,
  auto boolean not null default false,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  check (num_nonnulls(logged_review_id, google_review_id) = 1),
  foreign key (company_id, logged_review_id) references public.logged_reviews (company_id, id) on delete cascade,
  foreign key (company_id, google_review_id) references public.reviews (company_id, id) on delete cascade
);
comment on table public.review_credits is 'Who earned each review (a logged one or a Google one): each person credited earns the whole review bonus (settings.review_bonus).';
create unique index review_credits_logged_user_key on public.review_credits (logged_review_id, user_id) where logged_review_id is not null;
create unique index review_credits_google_user_key on public.review_credits (google_review_id, user_id) where google_review_id is not null;
create index review_credits_day_idx on public.review_credits (company_id, reviewed_on);
create index review_credits_user_idx on public.review_credits (user_id, reviewed_on);

-- A Google review's day: when it was posted, in the company's time zone.
create function private.google_review_day(p_review uuid) returns date
language sql stable security definer set search_path = '' as $$
  select (r.posted_at at time zone c.timezone)::date
  from public.reviews r join public.companies c on c.id = r.company_id
  where r.id = p_review
$$;
revoke all on function private.google_review_day(uuid) from public;

-- The review's day, copied in; only someone on this business's team can be credited (still on it,
-- and not a subcontractor: the same people private.is_member counts); who chose is whoever is
-- signed in (the server's guesses have nobody). The team check is for a new credit only, so a
-- review moved to another day still moves the credits of someone who has left since.
create function private.review_credit_fill() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (tg_op = 'INSERT' or new.user_id is distinct from old.user_id)
     and not exists (select 1 from public.memberships m
                      where m.company_id = new.company_id and m.user_id = new.user_id
                        and m.active and m.role <> 'subcontractor') then
    raise exception 'Only someone on the team can earn a review.' using errcode = '23514';
  end if;
  new.reviewed_on := coalesce(
    case when new.logged_review_id is not null
      then (select l.reviewed_on from public.logged_reviews l where l.id = new.logged_review_id)
      else private.google_review_day(new.google_review_id) end,
    new.reviewed_on);
  if tg_op = 'INSERT' then
    new.created_by := coalesce((select auth.uid()), new.created_by);
  end if;
  return new;
end $$;
revoke all on function private.review_credit_fill() from public;
create trigger review_credit_fill before insert or update on public.review_credits
  for each row execute function private.review_credit_fill();

-- A review deleted on Google isn't a review any more: nobody earns a bonus for it. (Google marks it
-- deleted rather than removing the row, so the foreign key's cascade wouldn't do it.) Without this
-- the crew's own count, which reads only their credits, would still count it.
create function private.google_review_deleted() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.review_credits where google_review_id = new.id;
  return new;
end $$;
revoke all on function private.google_review_deleted() from public;
create trigger review_credits_google_deleted after update of deleted_at on public.reviews
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function private.google_review_deleted();

-- A logged review moved to another day takes its credits with it.
create function private.logged_review_day_moved() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.review_credits set reviewed_on = new.reviewed_on where logged_review_id = new.id;
  return null;
end $$;
revoke all on function private.logged_review_day_moved() from public;
create trigger logged_review_day_moved after update of reviewed_on on public.logged_reviews
  for each row when (old.reviewed_on is distinct from new.reviewed_on) execute function private.logged_review_day_moved();

alter table public.review_credits enable row level security;
create policy review_credits_read on public.review_credits for select to authenticated
  using (private.is_member(company_id));
create policy review_credits_insert on public.review_credits for insert to authenticated
  with check (private.has_role(company_id, '{owner,admin,office}'));
create policy review_credits_delete on public.review_credits for delete to authenticated
  using (private.has_role(company_id, '{owner,admin,office}'));
revoke all on public.review_credits from anon;
-- No update: a credit is added or taken away (set_review_credits does both at once).
grant select, insert, delete on public.review_credits to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The server's note of which Google reviews it has guessed the crew for
-- ---------------------------------------------------------------------------------------------

create table public.review_credit_checks (
  google_review_id uuid primary key,
  company_id uuid not null references public.companies (id) on delete cascade,
  -- auto: it credited the latest job's crew; none: it found no job (the card asks "Who earned it?");
  -- hand: someone had already chosen, or chose since.
  state text not null check (state in ('auto', 'none', 'hand')),
  checked_at timestamptz not null default now(),
  foreign key (company_id, google_review_id) references public.reviews (company_id, id) on delete cascade
);
comment on table public.review_credit_checks is 'Google reviews the server has guessed the crew for (apps/api/src/services/reviewCredits.ts), so each is guessed once. The server''s alone.';
alter table public.review_credit_checks enable row level security;
create policy review_credit_checks_read on public.review_credit_checks for select to authenticated
  using (private.has_role(company_id, '{owner,admin,office,estimator}'));
revoke all on public.review_credit_checks from anon;
revoke insert, update, delete on public.review_credit_checks from authenticated;
grant select on public.review_credit_checks to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Changing who earned a review: everyone at once
-- ---------------------------------------------------------------------------------------------

-- p_kind is 'logged' or 'google'; p_users the people who earned it now (none clears it, and the
-- card asks "Who earned it?" again). Owners, admins and the office. Returns how many are credited.
create function public.set_review_credits(p_company uuid, p_kind text, p_review uuid, p_users uuid[]) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_users uuid[] := array(select distinct u from unnest(coalesce(p_users, '{}')) u where u is not null);
begin
  if not private.has_role(p_company, '{owner,admin,office}') then
    raise exception 'Only owners, admins and the office can change who earned a review.' using errcode = '42501';
  end if;
  if cardinality(v_users) > 50 then
    raise exception 'That''s more people than a review can have.' using errcode = '22023';
  end if;
  if p_kind = 'logged' then
    if not exists (select 1 from public.logged_reviews where id = p_review and company_id = p_company) then
      raise exception 'That review isn''t here any more.' using errcode = 'P0002';
    end if;
    delete from public.review_credits where company_id = p_company and logged_review_id = p_review and user_id <> all (v_users);
    insert into public.review_credits (company_id, logged_review_id, user_id)
      select p_company, p_review, u from unnest(v_users) u
      on conflict (logged_review_id, user_id) where logged_review_id is not null do update set auto = false;
  elsif p_kind = 'google' then
    if not exists (select 1 from public.reviews where id = p_review and company_id = p_company and deleted_at is null) then
      raise exception 'That review isn''t here any more.' using errcode = 'P0002';
    end if;
    delete from public.review_credits where company_id = p_company and google_review_id = p_review and user_id <> all (v_users);
    insert into public.review_credits (company_id, google_review_id, user_id)
      select p_company, p_review, u from unnest(v_users) u
      on conflict (google_review_id, user_id) where google_review_id is not null do update set auto = false;
    -- Chosen by a person now: the server never guesses over it.
    insert into public.review_credit_checks (google_review_id, company_id, state) values (p_review, p_company, 'hand')
      on conflict (google_review_id) do update set state = 'hand', checked_at = now();
  else
    raise exception 'A review is a logged one or a Google one.' using errcode = '22023';
  end if;
  return cardinality(v_users);
end $$;
revoke all on function public.set_review_credits(uuid, text, uuid, uuid[]) from public, anon;
grant execute on function public.set_review_credits(uuid, text, uuid, uuid[]) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The home page card's read
-- ---------------------------------------------------------------------------------------------

create function public.review_board(p_company uuid, p_from date, p_to date)
returns table (kind text, id uuid, reviewed_on date, rating smallint, reviewer text, client_id uuid, client_name text, comment text, source text, credited uuid[], auto boolean)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text;
begin
  if not private.has_role(p_company, '{owner,admin,office,estimator}') then
    raise exception 'Only the office sees the reviews here.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 120 then
    raise exception 'Pick up to 120 days of reviews.' using errcode = '22023';
  end if;
  select c.timezone into v_tz from public.companies c where c.id = p_company;
  return query
    select 'logged'::text, l.id, l.reviewed_on, l.rating, l.reviewer_name, l.client_id, cl.display_name, left(l.comment, 500), l.source,
           coalesce(array(select rc.user_id from public.review_credits rc where rc.logged_review_id = l.id order by rc.user_id), '{}'),
           coalesce((select bool_and(rc.auto) from public.review_credits rc where rc.logged_review_id = l.id), false)
      from public.logged_reviews l
      left join public.clients cl on cl.id = l.client_id
     where l.company_id = p_company and l.reviewed_on between p_from and p_to
    union all
    select 'google'::text, r.id, (r.posted_at at time zone v_tz)::date, r.rating,
           case when r.reviewer_anonymous then null else r.reviewer_name end,
           coalesce(r.client_id, m.client_id), cl.display_name, left(r.comment, 500), 'google'::text,
           coalesce(array(select rc.user_id from public.review_credits rc where rc.google_review_id = r.id order by rc.user_id), '{}'),
           coalesce((select bool_and(rc.auto) from public.review_credits rc where rc.google_review_id = r.id), false)
      from public.reviews r
      -- The one customer whose name is the reviewer's (exact, ignoring capitals, accents and spaces),
      -- when the Google app hasn't matched the review to one itself.
      left join lateral (
        select case when count(*) = 1 then (array_agg(c.id))[1] end as client_id
          from public.clients c
         where r.client_id is null and not r.reviewer_anonymous and c.company_id = r.company_id
           and c.name_key = private.name_key(r.reviewer_name)
      ) m on true
      left join public.clients cl on cl.id = coalesce(r.client_id, m.client_id)
     where r.company_id = p_company and r.deleted_at is null and r.seen_at > now() - interval '29 days'
       and r.posted_at >= (p_from::timestamp at time zone v_tz) and r.posted_at < ((p_to + 1)::timestamp at time zone v_tz);
end $$;
revoke all on function public.review_board(uuid, date, date) from public, anon;
grant execute on function public.review_board(uuid, date, date) to authenticated;

notify pgrst, 'reload schema';
