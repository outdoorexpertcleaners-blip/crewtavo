-- Upcoming Customer Factor jobs on the app's schedule. The nightly CF + GoHighLevel import
-- (packages/core/src/cfGhlImport.ts, apps/api/src/routes/cfGhlImport.ts) counted CF's job rows dated
-- after today and left them out. Now each customer's services on one upcoming day come in as one
-- active one-off job ("cf:upjob:<CF ID>:<day>"), with its lines and one visit on the schedule that
-- day at no set time (CF's export has no times), so the crew's schedule shows what's booked in CF
-- while both are in use.
--
-- How it keeps up with CF, night after night (one scheme, no duplicates):
--   * Still there: its lines, title and day are kept as CF has them.
--   * Moved in CF to another day: the importer pairs the day that went with the day that came, for
--     that customer (core pairMovedJobs), and the job here moves (its source ID and visit's day; a
--     time the office gave it is cleared, being for the old day).
--   * Gone from CF (cancelled there): called off here (close_upcoming): the job archived and marked
--     gone_from_cf, its visit cancelled. If CF has it again, it's back on.
--   * Its day passed and CF has it done: that night it's a past job row, "cf:job:<CF ID>:<day>", and
--     the jobs branch takes the upcoming one over. Untouched here, it's made again as the day's
--     finished work (exactly as every past CF job comes in); if the office worked on it here (a visit
--     started or finished, an invoice), it keeps the office's work and only takes the new source ID.
--     Either way the job is there once.
--   * A prospect who became a customer (P45 is C900): its upcoming jobs follow the new ID too.
--   * On-hold rows (no day, 12/31/69) are still left out and counted: the owner decides at the switch-over.
--
-- Nothing is said to anyone about them, now or later:
--   * The import is quiet (crewtavo.quiet, and crewtavo.schedule_quiet for the team's own schedule
--     notices): no activity, so no "visit booked" notice, no automation,
--     no Google Calendar push (and the outbox rows a visit makes are removed, as for past jobs).
--   * Day-before reminders leave out visits of jobs brought in from CF (emit_visit_reminders below),
--     and the automation engine skips any run about a CF job or its visits, whatever started it, even
--     a change made in the app later ("On my way" included): apps/api/src/services/automations.ts.
--     CF still sends its own reminders for its jobs while it's in use.
--
-- supabase/tests/cf_upcoming_jobs_test.sql covers it.

-- Whether an upcoming CF job is still only what the import made: its lines, its visit and the
-- numbers worked out from them, with nothing the office added. Only then may the import delete it
-- and make it again as the day's finished work; anything the office put on it (a photo or file, a
-- note, a crew or people on the visit, a time, a payment schedule, a change order, extras, pay,
-- time on the clock, an invoice, a visit started or finished...) keeps the job, so nothing is lost.
-- Every table that points at a job or a visit is looked at, so one added later is covered too.
create function private.cf_upjob_untouched(p_job uuid) returns boolean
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
                   or nullif(btrim(v.notes), '') is not null or v.invoice_id is not null or v.price is not null)) then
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
comment on function private.cf_upjob_untouched(uuid) is 'An upcoming CF job (cf:upjob:) with nothing on it but what the import made: safe for import_cf_ghl to make again as finished work.';
revoke execute on function private.cf_upjob_untouched(uuid) from public, anon, authenticated;

-- As in 202612010004001_ghl_deal_quotes.sql, with upcoming jobs (the upcoming_jobs and close_upcoming
-- kinds, the jobs branch taking an upcoming job over, and P to C renaming them too):
/**
 * Up to 500 rows of one kind for p_company, each with its source_id ("cf:…" or "ghl:…"):
 *   clients         id (the client already here it is, when the plan found one), display_name,
 *                   company_name, phone, email, notes, lead_source, status (lead, active, archived),
 *                   tags, sms_opt_out, email_opt_out, created_on, custom {cf_id, ghl_contact_id, cf_date_added},
 *                   property {line1, line2, city, region, postal_code};
 *   quotes          client_id, title, status (draft, sent, approved, lost), cf_status, brand,
 *                   created_on, pipeline_stage, lines [{name, description, quantity, unit_price}];
 *   jobs            client_id, title, done_on, invoice_numbers, lines. A job CF had booked ahead,
 *                   brought in as an upcoming job ("cf:upjob:<CF ID>:<day>"), is taken over by its
 *                   finished one ("cf:job:<CF ID>:<day>") once CF has it done: made again as done
 *                   work if nobody touched it here, else only renamed, so it's never there twice;
 *   upcoming_jobs   client_id, title, scheduled_on, moved_from, lines: a job CF has booked after today,
 *                   on the schedule that day at no set time. One here already is kept as CF has it
 *                   (its lines, title and day); moved_from is the one CF moved to this day;
 *   close_upcoming  the source IDs ("cf:upjob:…") of every upcoming job in tonight's files: any other
 *                   upcoming job still on here is called off (job archived and marked gone_from_cf,
 *                   its visit cancelled), and comes back if CF has it again. All in one call;
 *   requests        client_id, title, details, brand, stage, created_on;
 *   close_requests  the source IDs of GHL's deals still open: a request brought in for any other
 *                   that's still new is archived (its deal was won, lost or moved on in GHL). All
 *                   of them in one call: it's a list of IDs, not rows, and may be over 500.
 *   close_deals     the source IDs ("ghl:deal:…") of every deal brought in as a quote tonight: the
 *                   quote of any other deal is archived (marked gone_from_ghl), unless the office
 *                   took it on or archived it. All in one call, as close_requests.
 * The server's (the API checks the owner, admin or import key first). Returns [{source_id, id,
 * new, changed}] or, for a row that couldn't be brought in, [{source_id, error}]; for
 * close_requests and close_deals, {closed}.
 */
create or replace function public.import_cf_ghl(p_company uuid, p_kind text, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb;
  v_id uuid;
  v_src text;
  v_new boolean;
  v_owned boolean;
  v_ghl_on_cf boolean;
  v_changed boolean;
  v_client uuid;
  v_status text;
  v_old_status text;
  v_old_cf text;
  v_new_cf text;
  v_custom jsonb;
  v_want jsonb;
  v_have jsonb;
  v_visit uuid;
  v_old_ref text;
  v_new_ref text;
  v_n integer;
  v_gone boolean;
  v_up uuid;
  v_up_status text;
  v_keys text[];
  v_jobs uuid[];
  v_out jsonb := '[]';
begin
  if p_kind not in ('clients', 'quotes', 'jobs', 'upcoming_jobs', 'requests', 'close_requests', 'close_deals', 'close_upcoming') then
    raise exception 'Bring in clients, quotes, jobs, upcoming jobs or requests' using errcode = '22023';
  end if;
  -- The leads still open come as one list, however many there are; the rest in batches.
  if jsonb_typeof(p_rows) is distinct from 'array' or (p_kind not in ('close_requests', 'close_deals', 'close_upcoming') and jsonb_array_length(p_rows) > 500) then
    raise exception 'Bring in up to 500 at a time' using errcode = '22023';
  end if;
  if not exists (select 1 from public.companies where id = p_company) then
    raise exception 'Business not found' using errcode = 'P0002';
  end if;
  -- One import at a time for a business (the nightly one and one started by hand, say): the second
  -- waits for each batch of the first, then finds what it made by source ID instead of making it twice.
  perform pg_advisory_xact_lock(hashtextextended('import_cf_ghl:' || p_company::text, 0));
  perform set_config('crewtavo.quiet', 'on', true);
  -- The team isn't told either: CF moving, calling off or finishing one of its jobs sends no
  -- "moved" or "cancelled" notice to people the office put on the visit (private.schedule_quiet).
  perform set_config('crewtavo.schedule_quiet', 'on', true);
  perform private.cf_ghl_fields(p_company);

  if p_kind = 'close_requests' then
    update public.requests set status = 'archived'
     where company_id = p_company and starts_with(source_id, 'ghl:opp:') and status = 'new'
       and source_id <> all (array(select jsonb_array_elements_text(p_rows)));
    get diagnostics v_n = row_count;
    return jsonb_build_object('closed', v_n);
  end if;
  -- A deal GoHighLevel no longer has as one of the business's (deleted there, its contact now a test or
  -- one to delete, or open again at a lead stage): its quote is archived, and marked so the import
  -- brings it back if the deal turns up again. One the office took on or archived itself is left be.
  if p_kind = 'close_deals' then
    update public.quotes set status = 'archived', custom_fields = custom_fields || '{"gone_from_ghl": true}'
     where company_id = p_company and starts_with(source_id, 'ghl:deal:') and status in ('draft', 'sent', 'approved', 'lost')
       and source_id <> all (array(select jsonb_array_elements_text(p_rows)));
    get diagnostics v_n = row_count;
    return jsonb_build_object('closed', v_n);
  end if;

  -- An upcoming job CF no longer has (called off, or moved and not paired): called off here too,
  -- quietly. Only one still on and untouched by the office's own work: a job they completed or
  -- archived themselves, or a visit that started, is theirs now.
  if p_kind = 'close_upcoming' then
    select coalesce(array_agg(j.id), '{}') into v_jobs from public.jobs j
     where j.company_id = p_company and starts_with(j.source_id, 'cf:upjob:') and j.status = 'active'
       and j.source_id <> all (array(select jsonb_array_elements_text(p_rows)))
       and not exists (select 1 from public.visits v where v.job_id = j.id and v.status in ('en_route', 'in_progress', 'completed'));
    select coalesce(array_agg(id::text), '{}') into v_keys from public.visits where job_id = any (v_jobs) and status in ('unscheduled', 'scheduled');
    update public.visits set status = 'cancelled' where job_id = any (v_jobs) and status in ('unscheduled', 'scheduled');
    update public.jobs set status = 'archived', custom_fields = custom_fields || '{"gone_from_cf": true}' where id = any (v_jobs);
    delete from public.outbox where company_id = p_company and topic = 'calendar.visit' and payload ->> 'visit_id' = any (v_keys) and done_at is null;
    return jsonb_build_object('closed', cardinality(v_jobs));
  end if;

  for r in select value from jsonb_array_elements(p_rows) loop
    if coalesce(r ->> 'source_id', '') !~ '^(cf|ghl):' or length(r ->> 'source_id') > 100 then
      raise exception 'Each row needs its source_id (cf:… or ghl:…)' using errcode = '22023';
    end if;
    -- A row that can't come in is reported and the rest carry on.
    begin
      v_changed := false;

      if p_kind = 'clients' then
        v_id := null;
        v_src := null;
        v_old_cf := null;
        if nullif(r ->> 'id', '') is not null then
          select id, custom_fields ->> 'source_id', custom_fields ->> 'cf_id' into v_id, v_src, v_old_cf
            from public.clients where id = (r ->> 'id')::uuid and company_id = p_company;
        end if;
        if v_id is null then
          select id, custom_fields ->> 'source_id', custom_fields ->> 'cf_id' into v_id, v_src, v_old_cf from public.clients
           where company_id = p_company and custom_fields ->> 'source_id' = r ->> 'source_id' order by created_at limit 1;
        end if;
        v_new := v_id is null;
        v_owned := coalesce(starts_with(v_src, 'cf:') or starts_with(v_src, 'ghl:'), false);
        -- A GHL contact who turned out to be a CF record the import already has (one night the CF
        -- files didn't come, say): CF is the master list, so that client isn't the GHL row's to keep.
        v_ghl_on_cf := starts_with(r ->> 'source_id', 'ghl:') and coalesce(starts_with(v_src, 'cf:'), false);
        v_owned := v_owned and not v_ghl_on_cf;
        -- The CF ID it had and the one it has now (P45 and C900 once a prospect becomes a customer).
        v_old_cf := upper(coalesce(nullif(v_old_cf, ''), case when starts_with(v_src, 'cf:') then substr(v_src, 4) end));
        v_new_cf := upper(nullif(r #>> '{custom,cf_id}', ''));
        v_status := coalesce(r ->> 'status', 'lead');
        if v_status not in ('lead', 'active', 'archived') then
          raise exception 'A client comes in as a lead, active or archived' using errcode = '22023';
        end if;
        v_custom := jsonb_strip_nulls(jsonb_build_object('cf_id', r #>> '{custom,cf_id}', 'ghl_contact_id', r #>> '{custom,ghl_contact_id}',
                                                         'cf_date_added', r #>> '{custom,cf_date_added}'));
        if v_new then
          insert into public.clients (company_id, display_name, company_name, phone, email, notes, lead_source, status, tags, custom_fields, created_at)
          values (p_company, left(coalesce(nullif(btrim(r ->> 'display_name'), ''), 'Customer Factor client'), 200), nullif(r ->> 'company_name', ''),
                  nullif(r ->> 'phone', ''), nullif(r ->> 'email', ''), nullif(r ->> 'notes', ''), nullif(r ->> 'lead_source', ''), v_status,
                  array(select jsonb_array_elements_text(coalesce(r -> 'tags', '[]'))),
                  v_custom || jsonb_build_object('source_id', r ->> 'source_id'), coalesce(private.jobber_noon(r ->> 'created_on'), now()))
          returning id into v_id;
          v_changed := true;
        elsif v_owned then
          -- One an import made: kept as CF and GHL have it now.
          update public.clients c
             set display_name = left(coalesce(nullif(btrim(r ->> 'display_name'), ''), c.display_name), 200), company_name = nullif(r ->> 'company_name', ''),
                 phone = nullif(r ->> 'phone', ''), email = nullif(r ->> 'email', ''), notes = nullif(r ->> 'notes', ''),
                 lead_source = nullif(r ->> 'lead_source', ''), status = v_status, tags = array(select jsonb_array_elements_text(coalesce(r -> 'tags', '[]'))),
                 custom_fields = c.custom_fields || v_custom || jsonb_build_object('source_id', r ->> 'source_id')
           where c.id = v_id
             and (c.display_name, c.company_name, c.phone, c.email, c.notes, c.lead_source, c.status, c.tags, c.custom_fields)
                 is distinct from (left(coalesce(nullif(btrim(r ->> 'display_name'), ''), c.display_name), 200), nullif(r ->> 'company_name', ''),
                                   nullif(r ->> 'phone', ''), nullif(r ->> 'email', ''), nullif(r ->> 'notes', ''), nullif(r ->> 'lead_source', ''), v_status,
                                   array(select jsonb_array_elements_text(coalesce(r -> 'tags', '[]'))),
                                   c.custom_fields || v_custom || jsonb_build_object('source_id', r ->> 'source_id'));
          v_changed := found;
        elsif v_ghl_on_cf then
          -- Only its GHL ID and tags are added: name, phone, status, notes and address stay CF's.
          update public.clients c
             set custom_fields = c.custom_fields || v_custom,
                 tags = array(select distinct t from unnest(c.tags || array(select jsonb_array_elements_text(coalesce(r -> 'tags', '[]')))) t order by t)
           where c.id = v_id
             and (c.custom_fields, c.tags) is distinct from
                 (c.custom_fields || v_custom, array(select distinct t from unnest(c.tags || array(select jsonb_array_elements_text(coalesce(r -> 'tags', '[]')))) t order by t));
          v_changed := found;
        else
          -- One the app made: only its CF and GHL IDs are noted.
          update public.clients c set custom_fields = c.custom_fields || v_custom
           where c.id = v_id and c.custom_fields is distinct from c.custom_fields || v_custom;
          v_changed := found;
        end if;
        -- A prospect who became a customer in CF (P45 is now C900): their quotes and jobs follow the new
        -- ID, whether the import made the client or only linked one the app made, so the next night
        -- finds them rather than bringing them in again under C900.
        if not v_new and v_old_cf ~ '^[CP][0-9]+$' and v_new_cf ~ '^[CP][0-9]+$' and v_old_cf <> v_new_cf then
          v_old_ref := v_old_cf || ':';
          v_new_ref := v_new_cf || ':';
          update public.quotes q set source_id = 'cf:est:' || v_new_ref || substr(q.source_id, length('cf:est:' || v_old_ref) + 1)
           where q.company_id = p_company and q.client_id = v_id and starts_with(q.source_id, 'cf:est:' || v_old_ref)
             and not exists (select 1 from public.quotes o where o.company_id = p_company
                               and o.source_id = 'cf:est:' || v_new_ref || substr(q.source_id, length('cf:est:' || v_old_ref) + 1));
          v_changed := v_changed or found;
          update public.jobs j set source_id = 'cf:job:' || v_new_ref || substr(j.source_id, length('cf:job:' || v_old_ref) + 1)
           where j.company_id = p_company and j.client_id = v_id and starts_with(j.source_id, 'cf:job:' || v_old_ref)
             and not exists (select 1 from public.jobs o where o.company_id = p_company
                               and o.source_id = 'cf:job:' || v_new_ref || substr(j.source_id, length('cf:job:' || v_old_ref) + 1));
          v_changed := v_changed or found;
          update public.jobs j set source_id = 'cf:upjob:' || v_new_ref || substr(j.source_id, length('cf:upjob:' || v_old_ref) + 1)
           where j.company_id = p_company and j.client_id = v_id and starts_with(j.source_id, 'cf:upjob:' || v_old_ref)
             and not exists (select 1 from public.jobs o where o.company_id = p_company
                               and o.source_id = 'cf:upjob:' || v_new_ref || substr(j.source_id, length('cf:upjob:' || v_old_ref) + 1));
          v_changed := v_changed or found;
        end if;
        -- Opted out of texts in GHL, so here too. Never the other way: an opt-out stays.
        if coalesce((r ->> 'sms_opt_out')::boolean, false) then
          update public.clients set sms_opt_out_at = now() where id = v_id and sms_opt_out_at is null;
          v_changed := v_changed or found;
        end if;
        -- Unsubscribed from email in GHL (do not disturb for everything or for email, or an unsubscribe
        -- tag): no marketing email from here either. Never turned back on.
        if coalesce((r ->> 'email_opt_out')::boolean, false) then
          update public.clients set marketing_opt_out = true where id = v_id and not marketing_opt_out;
          v_changed := v_changed or found;
        end if;
        if (v_new or v_owned) and jsonb_typeof(r -> 'property') = 'object' and nullif(btrim(r #>> '{property,line1}'), '') is not null
           and not exists (select 1 from public.properties p where p.client_id = v_id
                             and lower(regexp_replace(p.line1, '[^a-zA-Z0-9]', '', 'g')) = lower(regexp_replace(r #>> '{property,line1}', '[^a-zA-Z0-9]', '', 'g'))) then
          insert into public.properties (company_id, client_id, line1, line2, city, region, postal_code)
          values (p_company, v_id, left(btrim(r #>> '{property,line1}'), 200), nullif(r #>> '{property,line2}', ''), nullif(r #>> '{property,city}', ''),
                  nullif(r #>> '{property,region}', ''), nullif(r #>> '{property,postal_code}', ''));
          v_changed := true;
        end if;

      else
        select id into v_client from public.clients where id = (nullif(r ->> 'client_id', ''))::uuid and company_id = p_company;
        if v_client is null then
          raise exception 'Its client isn''t here' using errcode = 'P0002';
        end if;
        v_want := private.cf_ghl_lines(r -> 'lines');

        if p_kind = 'quotes' then
          v_status := r ->> 'status';
          if v_status is null or v_status not in ('draft', 'sent', 'approved', 'lost') then
            raise exception 'A quote comes in as draft, sent, approved or lost' using errcode = '22023';
          end if;
          select id, status, coalesce(custom_fields ? 'gone_from_ghl', false) into v_id, v_old_status, v_gone
            from public.quotes where company_id = p_company and source_id = r ->> 'source_id';
          v_new := not found;
          -- A deal's quote close_deals archived and GHL has again: it comes back as GHL has it.
          if v_gone and v_old_status = 'archived' then
            v_old_status := 'lost';
          end if;
          if v_new then
            -- Made as it is in CF, status and all, in one insert: what tells the office about a quote
            -- (quote alerts, referrals) goes by its status changing, and this is history, not news. Its
            -- lines go on after, as the server, so an approved quote still takes them;
            -- every_job_items_added: no trip charge joins them. Sent and approved on the estimate's
            -- day, so the dashboards don't count years of CF's estimates as sent or won today.
            insert into public.quotes (company_id, client_id, property_id, title, brand, every_job_items_added, source_id, custom_fields, pipeline_stage, created_at,
                                       status, sent_at, approved_at)
            values (p_company, v_client, (select id from public.properties where client_id = v_client order by created_at, id limit 1),
                    left(coalesce(nullif(btrim(r ->> 'title'), ''), 'Customer Factor estimate'), 200), nullif(r ->> 'brand', ''), true, r ->> 'source_id',
                    jsonb_strip_nulls(jsonb_build_object('cf_status', nullif(r ->> 'cf_status', ''))), nullif(r ->> 'pipeline_stage', ''),
                    coalesce(private.jobber_noon(r ->> 'created_on'), now()),
                    v_status,
                    case when v_status <> 'draft' then coalesce(private.jobber_noon(r ->> 'created_on'), now()) end,
                    case when v_status = 'approved' then coalesce(private.jobber_noon(r ->> 'created_on'), now()) end)
            returning id into v_id;
            v_have := '[]';
            v_changed := true;
          elsif v_old_status in ('converted', 'archived') then
            -- The office has taken it on: it stays as they left it.
            v_have := v_want;
          else
            select coalesce(jsonb_agg(jsonb_build_object('name', name, 'description', description, 'quantity', round(quantity, 2), 'unit_price', round(unit_price, 2)) order by sort, id), '[]')
              into v_have from public.quote_line_items where quote_id = v_id;
          end if;
          if v_have is distinct from v_want then
            delete from public.quote_line_items where quote_id = v_id;
            insert into public.quote_line_items (company_id, quote_id, name, description, quantity, unit_price, taxable, sort)
            select p_company, v_id, l ->> 'name', l ->> 'description', (l ->> 'quantity')::numeric, (l ->> 'unit_price')::numeric, false, n
              from jsonb_array_elements(v_want) with ordinality as x(l, n);
            v_changed := true;
          end if;
          if v_old_status is null or v_old_status not in ('converted', 'archived') then
            update public.quotes q
               set status = v_status, title = left(coalesce(nullif(btrim(r ->> 'title'), ''), q.title), 200), brand = nullif(r ->> 'brand', ''),
                   pipeline_stage = nullif(r ->> 'pipeline_stage', ''),
                   custom_fields = (q.custom_fields - 'gone_from_ghl') || jsonb_strip_nulls(jsonb_build_object('cf_status', nullif(r ->> 'cf_status', ''))),
                   sent_at = case when v_status <> 'draft' then coalesce(q.sent_at, private.jobber_noon(r ->> 'created_on'), now()) else q.sent_at end,
                   approved_at = case when v_status = 'approved' then coalesce(q.approved_at, private.jobber_noon(r ->> 'created_on'), now()) else q.approved_at end
             where q.id = v_id
               and (q.status, q.title, q.brand, q.pipeline_stage, q.custom_fields)
                   is distinct from (v_status, left(coalesce(nullif(btrim(r ->> 'title'), ''), q.title), 200), nullif(r ->> 'brand', ''), nullif(r ->> 'pipeline_stage', ''),
                                     (q.custom_fields - 'gone_from_ghl') || jsonb_strip_nulls(jsonb_build_object('cf_status', nullif(r ->> 'cf_status', ''))));
            v_changed := v_changed or (found and not v_new);
          end if;

        elsif p_kind = 'jobs' then
          select id into v_id from public.jobs where company_id = p_company and source_id = r ->> 'source_id';
          v_new := not found;
          v_custom := jsonb_strip_nulls(jsonb_build_object('cf_invoice', nullif(array_to_string(array(select jsonb_array_elements_text(coalesce(r -> 'invoice_numbers', '[]'))), ', '), '')));
          -- The upcoming job this was ("cf:upjob:" and the same CF ID and day), now CF has it done. Left
          -- as the import made it (nothing added here: private.cf_upjob_untouched), it's made again below
          -- as the day's finished work, the way every past job comes in. Anything the office added
          -- (work, an invoice, a photo, a note, people...) keeps it: it only takes the finished job's
          -- source ID, so it's there once and nothing on it is lost.
          v_up := null;
          if v_new and starts_with(r ->> 'source_id', 'cf:job:') then
            select id, status into v_up, v_up_status from public.jobs
             where company_id = p_company and source_id = 'cf:upjob:' || substr(r ->> 'source_id', length('cf:job:') + 1);
            if v_up is not null then
              if v_up_status in ('active', 'archived') and private.cf_upjob_untouched(v_up) then
                delete from public.outbox where company_id = p_company and topic = 'calendar.visit' and payload ->> 'visit_id' in (select id::text from public.visits where job_id = v_up) and done_at is null;
                delete from public.jobs where id = v_up;
              else
                update public.jobs set source_id = r ->> 'source_id', custom_fields = (custom_fields - 'gone_from_cf') || v_custom where id = v_up;
                v_id := v_up;
                v_new := false;
                v_changed := true;
                v_want := null;
              end if;
            end if;
          end if;
          if v_want is null then
            -- Taken over from the office's own work above: nothing more to bring up to date.
            null;
          elsif v_new then
            -- Done and closed: a completed one-off job with its one completed visit that day.
            insert into public.jobs (company_id, client_id, property_id, title, kind, status, visit_duration_min, source_id, custom_fields, created_at)
            values (p_company, v_client, (select id from public.properties where client_id = v_client order by created_at, id limit 1),
                    left(coalesce(nullif(btrim(r ->> 'title'), ''), 'Customer Factor job'), 200), 'one_off', 'completed', 60, r ->> 'source_id', v_custom,
                    coalesce(private.jobber_noon(r ->> 'done_on'), now()))
            returning id into v_id;
            insert into public.job_line_items (company_id, job_id, name, description, quantity, unit_price, taxable, sort)
            select p_company, v_id, l ->> 'name', l ->> 'description', (l ->> 'quantity')::numeric, (l ->> 'unit_price')::numeric, false, n
              from jsonb_array_elements(v_want) with ordinality as x(l, n);
            if nullif(r ->> 'done_on', '') is not null then
              insert into public.visits (company_id, job_id, property_id, title, kind, scheduled_on, status, completed_at)
              select p_company, v_id, j.property_id, j.title, 'job', (r ->> 'done_on')::date, 'completed', private.jobber_noon(r ->> 'done_on')
                from public.jobs j where j.id = v_id
              returning id into v_visit;
              -- History, not something to put on the business's Google Calendar.
              delete from public.outbox where company_id = p_company and topic = 'calendar.visit' and payload ->> 'visit_id' = v_visit::text and done_at is null;
            end if;
            v_changed := true;
          else
            select coalesce(jsonb_agg(jsonb_build_object('name', name, 'description', description, 'quantity', round(quantity, 2), 'unit_price', round(unit_price, 2)) order by sort, id), '[]')
              into v_have from public.job_line_items where job_id = v_id;
            if v_have is distinct from v_want then
              delete from public.job_line_items where job_id = v_id;
              insert into public.job_line_items (company_id, job_id, name, description, quantity, unit_price, taxable, sort)
              select p_company, v_id, l ->> 'name', l ->> 'description', (l ->> 'quantity')::numeric, (l ->> 'unit_price')::numeric, false, n
                from jsonb_array_elements(v_want) with ordinality as x(l, n);
              v_changed := true;
            end if;
            update public.jobs j set title = left(coalesce(nullif(btrim(r ->> 'title'), ''), j.title), 200), custom_fields = j.custom_fields || v_custom
             where j.id = v_id and (j.title, j.custom_fields) is distinct from (left(coalesce(nullif(btrim(r ->> 'title'), ''), j.title), 200), j.custom_fields || v_custom);
            v_changed := v_changed or found;
          end if;

        elsif p_kind = 'upcoming_jobs' then
          if coalesce(r ->> 'source_id', '') !~ '^cf:upjob:[CP][0-9]+:[0-9]{4}-[0-9]{2}-[0-9]{2}$' or nullif(r ->> 'scheduled_on', '') is null then
            raise exception 'An upcoming job needs its source_id (cf:upjob:<CF ID>:<day>) and its day' using errcode = '22023';
          end if;
          select id, status, coalesce(custom_fields ? 'gone_from_cf', false) into v_id, v_old_status, v_gone
            from public.jobs where company_id = p_company and source_id = r ->> 'source_id';
          -- CF moved it here from another day: the job here moves with it.
          if v_id is null and starts_with(r ->> 'moved_from', 'cf:upjob:') then
            update public.jobs set source_id = r ->> 'source_id'
             where company_id = p_company and source_id = r ->> 'moved_from' and status = 'active' and client_id = v_client
            returning id, status, false into v_id, v_old_status, v_gone;
          end if;
          v_new := v_id is null;
          if v_new then
            -- On the schedule that day at no set time (CF's export has none), for the work CF has
            -- booked: an active one-off job and its one visit. Quiet: no notices, no "visit booked".
            insert into public.jobs (company_id, client_id, property_id, title, kind, status, visit_duration_min, source_id, custom_fields, created_at)
            values (p_company, v_client, (select id from public.properties where client_id = v_client order by created_at, id limit 1),
                    left(coalesce(nullif(btrim(r ->> 'title'), ''), 'Customer Factor job'), 200), 'one_off', 'active', 60, r ->> 'source_id', '{}', now())
            returning id into v_id;
            insert into public.job_line_items (company_id, job_id, name, description, quantity, unit_price, taxable, sort)
            select p_company, v_id, l ->> 'name', l ->> 'description', (l ->> 'quantity')::numeric, (l ->> 'unit_price')::numeric, false, n
              from jsonb_array_elements(v_want) with ordinality as x(l, n);
            insert into public.visits (company_id, job_id, property_id, title, kind, scheduled_on, status)
            select p_company, v_id, j.property_id, j.title, 'job', (r ->> 'scheduled_on')::date, 'scheduled'
              from public.jobs j where j.id = v_id;
            v_changed := true;
          elsif v_old_status = 'active' or (v_old_status = 'archived' and v_gone) then
            -- Still CF's (on, or called off by the import and back in CF's files): kept as CF has it.
            if v_old_status = 'archived' then
              update public.jobs set status = 'active', custom_fields = custom_fields - 'gone_from_cf' where id = v_id;
              update public.visits set status = 'scheduled' where job_id = v_id and status = 'cancelled';
              v_changed := true;
            end if;
            select coalesce(jsonb_agg(jsonb_build_object('name', name, 'description', description, 'quantity', round(quantity, 2), 'unit_price', round(unit_price, 2)) order by sort, id), '[]')
              into v_have from public.job_line_items where job_id = v_id;
            if v_have is distinct from v_want then
              delete from public.job_line_items where job_id = v_id;
              insert into public.job_line_items (company_id, job_id, name, description, quantity, unit_price, taxable, sort)
              select p_company, v_id, l ->> 'name', l ->> 'description', (l ->> 'quantity')::numeric, (l ->> 'unit_price')::numeric, false, n
                from jsonb_array_elements(v_want) with ordinality as x(l, n);
              v_changed := true;
            end if;
            update public.jobs j set title = left(coalesce(nullif(btrim(r ->> 'title'), ''), j.title), 200)
             where j.id = v_id and j.title is distinct from left(coalesce(nullif(btrim(r ->> 'title'), ''), j.title), 200);
            v_changed := v_changed or found;
            -- Its day, as CF has it now. A time the office gave it was for the old day, so it goes.
            update public.visits set scheduled_on = (r ->> 'scheduled_on')::date, starts_at = null, ends_at = null
             where job_id = v_id and status = 'scheduled' and scheduled_on is distinct from (r ->> 'scheduled_on')::date;
            v_changed := v_changed or found;
            if not exists (select 1 from public.visits where job_id = v_id) then
              insert into public.visits (company_id, job_id, property_id, title, kind, scheduled_on, status)
              select p_company, v_id, j.property_id, j.title, 'job', (r ->> 'scheduled_on')::date, 'scheduled' from public.jobs j where j.id = v_id;
              v_changed := true;
            end if;
          end if;
          -- CF's work, not something to put on the business's Google Calendar from here.
          delete from public.outbox where company_id = p_company and topic = 'calendar.visit'
             and payload ->> 'visit_id' in (select id::text from public.visits where job_id = v_id) and done_at is null;

        else
          if coalesce(r ->> 'stage', '') not in ('inbound', 'hot', 'reached_out', 'estimate_booked', 'remote_quote') then
            raise exception 'A lead comes in at one of the lead stages' using errcode = '22023';
          end if;
          select id, status into v_id, v_old_status from public.requests where company_id = p_company and source_id = r ->> 'source_id';
          v_new := not found;
          if v_new then
            insert into public.requests (company_id, client_id, property_id, title, details, brand, stage, status, source, source_id, created_at)
            values (p_company, v_client, (select id from public.properties where client_id = v_client order by created_at, id limit 1),
                    left(coalesce(nullif(btrim(r ->> 'title'), ''), 'Lead from GoHighLevel'), 200), nullif(r ->> 'details', ''), nullif(r ->> 'brand', ''),
                    r ->> 'stage', 'new', 'manual', r ->> 'source_id', coalesce(private.jobber_noon(r ->> 'created_on'), now()))
            returning id into v_id;
            v_changed := true;
          elsif v_old_status = 'new' then
            -- Still a lead nobody has taken on here: where GHL has it now.
            update public.requests q set stage = r ->> 'stage', brand = nullif(r ->> 'brand', ''), details = nullif(r ->> 'details', '')
             where q.id = v_id and (q.stage, q.brand, q.details) is distinct from (r ->> 'stage', nullif(r ->> 'brand', ''), nullif(r ->> 'details', ''));
            v_changed := found;
          end if;
        end if;
      end if;

      v_out := v_out || jsonb_build_array(jsonb_build_object('source_id', r ->> 'source_id', 'id', v_id, 'new', v_new, 'changed', v_changed));
    exception when others then
      v_out := v_out || jsonb_build_array(jsonb_build_object('source_id', r ->> 'source_id', 'error', sqlerrm));
    end;
  end loop;
  return v_out;
end $$;
revoke execute on function public.import_cf_ghl(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.import_cf_ghl(uuid, text, jsonb) to service_role;


-- As in 20261113000520_reminder_for_a_moved_visit.sql, but never for a visit of a job brought in
-- from Customer Factor (its source_id starts "cf:"): CF reminds its own customers while it's in use.
create or replace function public.emit_visit_reminders() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  with due as (
    select v.id, v.company_id, v.title, v.scheduled_on, private.visit_client(v) as client_id
    from public.visits v
    join public.companies c on c.id = v.company_id
    where v.status = 'scheduled'
      and v.kind in ('job', 'assessment')
      and v.scheduled_on = ((now() at time zone c.timezone)::date + 1)
      and extract(hour from now() at time zone c.timezone) >= 8 -- sent in the morning, not at midnight
      and exists (select 1 from public.automation_rules r where r.company_id = v.company_id and r.enabled and r.trigger = 'visit.reminder')
      and not exists (select 1 from public.activity a where a.subject_id = v.id and a.verb = 'visit.reminder'
                        and coalesce(a.data ->> 'scheduled_on', v.scheduled_on::text) = v.scheduled_on::text)
      and not exists (select 1 from public.jobs j where j.id = v.job_id and starts_with(j.source_id, 'cf:'))
  )
  insert into public.activity (company_id, actor_id, verb, subject_type, subject_id, summary, data)
  select d.company_id, null, 'visit.reminder', 'visit', d.id, 'Reminder due: ' || d.title,
         jsonb_build_object('client_id', d.client_id, 'scheduled_on', d.scheduled_on)
  from due d where d.client_id is not null;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

notify pgrst, 'reload schema';
