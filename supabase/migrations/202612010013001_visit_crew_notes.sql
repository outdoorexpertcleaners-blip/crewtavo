-- The crew's notes for the office, kept apart from the office's instructions for the crew.
--
-- A visit had one text, visits.notes, used two ways: the office wrote "Instructions for the crew"
-- in it when scheduling (the visit form: a gate code, "use the back driveway"), and the crew's phone
-- showed the same text as an editable "Notes for the office" box that saved as they typed. So the
-- office's instructions turned up on the phone under the wrong heading, and whatever the crew typed
-- there replaced them (the gate code gone for the next visit, and for the office).
--
-- Now there are two:
--   * notes       the office's instructions for the crew. The crew reads them, in the Instructions
--                 card with the job's instructions, and can't change them: only people who may
--                 change visits (DISPATCH: owner, admin, office, estimator, crew lead) do
--                 (visit_crew_guard below), and a sub never (visit_sub_guard below).
--   * crew_notes  the crew's notes for the office, written on the phone. The people on the visit
--                 change it as they could change notes before (visits_update_assigned for the
--                 crew, the sub's own policy for subs), and the office reads it on the visit
--                 (Schedule and the job page: VisitDetails).
--
-- What's in notes now stays as the instructions: most of it was written by the office, and the
-- crew's text can't be told apart from it afterwards.
--
-- supabase/tests/visit_crew_notes_test.sql covers it.

alter table public.visits add column crew_notes text check (char_length(crew_notes) <= 5000);
comment on column public.visits.crew_notes is 'The crew''s notes for the office, written on the phone. The office''s instructions for the crew are in notes.';
comment on column public.visits.notes is 'The office''s instructions for the crew (the visit form''s "Instructions for the crew"). The crew reads them; its own notes go in crew_notes.';

-- As in 20261019002200_routes.sql, with the instructions (notes) among what the field crew can't
-- change: someone who isn't one of the people who change visits writes in crew_notes.
create or replace function private.visit_crew_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is not null
     and (new.starts_at is distinct from old.starts_at or new.ends_at is distinct from old.ends_at
          or new.scheduled_on is distinct from old.scheduled_on or new.crew_id is distinct from old.crew_id
          or new.job_id is distinct from old.job_id or new.property_id is distinct from old.property_id
          or new.request_id is distinct from old.request_id
          or new.route_order is distinct from old.route_order or new.time_fixed is distinct from old.time_fixed)
     and not (private.schedules_crew(new.company_id, old.crew_id) and private.schedules_crew(new.company_id, new.crew_id)) then
    if private.has_role(new.company_id, '{crew_lead}') then
      raise exception 'You can change your own crew''s visits. Ask the office to move this one.' using errcode = '22023';
    end if;
    raise exception 'Your role can''t reschedule visits' using errcode = '42501';
  end if;
  if (select auth.uid()) is not null and private.has_role(new.company_id, '{crew_lead}')
     and not private.schedules_crew(new.company_id, old.crew_id) and not private.assigned_to_visit(old.id) then
    raise exception 'You can change your own crew''s visits. Ask the office to change this one.' using errcode = '22023';
  end if;
  if (select auth.uid()) is not null and new.invoice_id is distinct from old.invoice_id
     and not (private.has_role(new.company_id, '{owner,admin,office}') and private.has_perm(new.company_id, 'invoices')) then
    raise exception 'Only the office changes which invoice billed a visit' using errcode = '42501';
  end if;
  if (select auth.uid()) is not null and new.notes is distinct from old.notes
     and not private.has_role(new.company_id, '{owner,admin,office,estimator,crew_lead}') then
    raise exception 'The instructions are the office''s. Write yours in Notes for the office.' using errcode = '42501';
  end if;
  return new;
end $$;

-- As in 20261105000210_on_my_way_eta.sql, with the sub's notes in crew_notes, not notes (the
-- office's instructions).
create or replace function private.visit_sub_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  free constant text[] := array['status', 'crew_notes', 'completed_at', 'completed_by', 'updated_at', 'eta_at'];
begin
  if (select auth.uid()) is null or not (old.company_id = any (private.sub_companies())) then return new; end if;
  if to_jsonb(new) - free is distinct from to_jsonb(old) - free then
    raise exception 'You can change a visit''s status and your notes for the office. Ask the office about anything else.' using errcode = '42501';
  end if;
  if new.status is distinct from old.status
     and (old.status in ('completed', 'cancelled') or new.status not in ('scheduled', 'en_route', 'in_progress', 'completed')) then
    raise exception 'Ask the office to cancel, move or reopen this visit.' using errcode = '42501';
  end if;
  new.completed_at := case
    when new.status = 'completed' and old.completed_at is null
         and new.completed_at <= now() and new.completed_at >= now() - interval '3 days' then new.completed_at
    when new.status = 'completed' then coalesce(old.completed_at, now())
    else old.completed_at end;
  new.completed_by := case when new.status = 'completed' and old.completed_at is null then (select auth.uid()) else old.completed_by end;
  return new;
end $$;

-- As in 202612010012001_cf_upcoming_jobs.sql, with the crew's notes counting as work done here like
-- the office's: an upcoming CF job whose visit has either is kept, not made again.
create or replace function private.cf_upjob_untouched(p_job uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_visits uuid[];
  r record;
  v_found boolean;
begin
  select coalesce(array_agg(id), '{}') into v_visits from public.visits where job_id = p_job;
  if exists (select 1 from public.jobs j where j.id = p_job
              and (j.quote_id is not null or nullif(btrim(j.instructions), '') is not null or j.po_number is not null
                   or j.salesperson_id is not null or j.default_crew_id is not null)) then
    return false;
  end if;
  if exists (select 1 from public.visits v where v.job_id = p_job
              and (v.status not in ('scheduled', 'cancelled', 'unscheduled') or v.crew_id is not null or v.starts_at is not null
                   or nullif(btrim(v.notes), '') is not null or nullif(btrim(v.crew_notes), '') is not null
                   or v.invoice_id is not null or v.price is not null)) then
    return false;
  end if;
  if exists (select 1 from public.attachments a
              where (a.owner_type = 'job' and a.owner_id = p_job) or (a.owner_type = 'visit' and a.owner_id = any (v_visits))) then
    return false;
  end if;
  -- Anything else pointing at the job or its visit, except what the import itself makes.
  for r in
    select c.conrelid::regclass as tbl, a.attname as col, c.confrelid = 'public.jobs'::regclass as on_job
      from pg_catalog.pg_constraint c
      cross join lateral unnest(c.conkey, c.confkey) as k(own, ref)
      join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.own
      join pg_catalog.pg_attribute ra on ra.attrelid = c.confrelid and ra.attnum = k.ref
     where c.contype = 'f' and ra.attname = 'id'
       and c.confrelid in ('public.jobs'::regclass, 'public.visits'::regclass)
       and c.conrelid not in ('public.visits'::regclass, 'public.job_line_items'::regclass,
                              'public.job_financials'::regclass, 'public.job_profit_alerts'::regclass)
  loop
    execute format('select exists (select 1 from %s where %I = any ($1))', r.tbl, r.col)
       into v_found using case when r.on_job then array[p_job] else v_visits end;
    if v_found then return false; end if;
  end loop;
  return true;
end $$;

notify pgrst, 'reload schema';
