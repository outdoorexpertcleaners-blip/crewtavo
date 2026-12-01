-- GoHighLevel's deals as quotes: the sales numbers match GoHighLevel's (the owner's words: "The data
-- is clean in GoHighLevel. I really just wanted to match it."). The nightly import
-- (packages/core/src/cfGhlImport.ts, public.import_cf_ghl in 202612010001001_cf_ghl_import.sql) now
-- brings every deal in as a quote of its own, source_id "ghl:deal:<deal id>": one line worth the
-- deal's value, won → approved, lost or abandoned → lost, open in Quote Sent → sent, all dated the
-- day GHL made the deal. import_cf_ghl takes them as they are (its quotes branch only needs a client
-- of the business and a source_id starting "cf:" or "ghl:"), quietly, so nobody is told.
--
-- What changes: a deal's quote is history, as a Customer Factor estimate is, so the protections
-- those have now cover quotes whose source_id starts "ghl:" too:
--   * it can't be sent from the app (quote_send_problem);
--   * only the import changes how it stands (cf_status_guard): not the Client Hub, an assistant or
--     anyone signed in. The office can still archive it or take it on;
--   * a won deal stays "approved" (it never becomes a job here), so "Re-engage past clients"
--     (private.inactive_clients) doesn't take it for work waiting to be booked: only a deal quoted in
--     the last six months holds that email back, as any recent quote does.
--   * a deal GHL no longer has (deleted there, its contact now marked as a test or to delete, or
--     open again at a lead stage) has its quote archived by the import (import_cf_ghl's new
--     close_deals call), so the app's numbers follow GHL's; if the deal turns up again it comes back.
-- The Client Hub never lists or opens one: apps/api/src/routes/public.ts checks "cf:" and "ghl:".
--
-- supabase/tests/cf_ghl_import_test.sql covers it.

-- As in 202612010001001_cf_ghl_import.sql, and a quote made from a GoHighLevel deal can't be sent either.
create or replace function public.quote_send_problem(p_quote uuid) returns text
language sql stable security invoker set search_path = '' as $$
  select coalesce(
    (select 'This quote is Customer Factor history, so it can''t be sent from here. Copy it to a new quote to send it.'
       from public.quotes q where q.id = p_quote and starts_with(q.source_id, 'cf:')),
    (select 'This quote is GoHighLevel history (a deal brought in from there), so it can''t be sent from here. Make a new quote to send one.'
       from public.quotes q where q.id = p_quote and starts_with(q.source_id, 'ghl:')),
    (select private.schedule_date_problem(q.payment_schedule, private.company_today(q.company_id))
       from public.quotes q where q.id = p_quote and q.payment_schedule is not null and q.status not in ('approved', 'converted')))
$$;

-- As in 202612010001001_cf_ghl_import.sql, saying which system's history it is.
create or replace function private.cf_quote_status_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('crewtavo.quiet', true), '') <> 'on' and new.status not in ('converted', 'archived') then
    if starts_with(old.source_id, 'ghl:') then
      raise exception 'This quote is GoHighLevel history, so it can''t be answered or changed here. Make a new quote instead.' using errcode = '22023';
    end if;
    raise exception 'This quote is Customer Factor history, so it can''t be answered or changed here. Copy it to a new quote instead.' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function private.cf_quote_status_guard() from public;

drop trigger if exists cf_status_guard on public.quotes;
create trigger cf_status_guard before update of status on public.quotes
  for each row when ((starts_with(old.source_id, 'cf:') or starts_with(old.source_id, 'ghl:')) and new.status is distinct from old.status)
  execute function private.cf_quote_status_guard();

-- As in 202612010001001_cf_ghl_import.sql, but a won GoHighLevel deal (an approved quote whose
-- source_id starts "ghl:") isn't work still waiting to be booked: it never becomes a job here.
create or replace function private.inactive_clients(p_company uuid, p_days integer, p_now timestamptz)
returns table (client_id uuid, last_visit_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with zone as (
    select coalesce(timezone, 'UTC') as tz, (p_now at time zone coalesce(timezone, 'UTC'))::date as today
      from public.companies where id = p_company
  ), last as (
    select x.client_id, max(x.completed_at) as last_visit_at from (
      select j.client_id, v.completed_at from public.visits v join public.jobs j on j.id = v.job_id
       where v.company_id = p_company and v.status = 'completed' and v.kind in ('job', 'assessment') and v.completed_at is not null
         and not coalesce(starts_with(j.source_id, 'cf:'), false)
      union all
      select q.client_id, v.completed_at from public.visits v join public.requests q on q.id = v.request_id
       where v.company_id = p_company and v.job_id is null and v.status = 'completed' and v.kind in ('job', 'assessment') and v.completed_at is not null
    ) x group by x.client_id
  )
  select l.client_id, l.last_visit_at
    from last l join public.clients c on c.id = l.client_id cross join zone z
   where c.company_id = p_company
     and (l.last_visit_at at time zone z.tz)::date <= z.today - p_days
     and (l.last_visit_at at time zone z.tz)::date >= z.today - 1095
     and c.status <> 'archived' and not c.marketing_opt_out
     and c.email is not null and trim(c.email) ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
     and not exists (
       select 1 from public.jobs j
        where j.client_id = c.id and j.status = 'active'
          and (j.kind = 'recurring'
               or not exists (select 1 from public.visits v where v.job_id = j.id and v.status = 'completed' and v.kind in ('job', 'assessment'))))
     and not exists (
       select 1 from public.visits v
         left join public.jobs j on j.id = v.job_id
         left join public.requests q on q.id = v.request_id
        where v.company_id = p_company and coalesce(j.client_id, q.client_id) = c.id
          and v.kind <> 'task' and v.status in ('unscheduled', 'scheduled', 'en_route', 'in_progress')
          and coalesce(v.scheduled_on, (v.starts_at at time zone z.tz)::date, z.today) >= z.today)
     and not exists (select 1 from public.requests q where q.client_id = c.id and q.status in ('new', 'assessment_scheduled', 'assessment_complete'))
     and not exists (
       select 1 from public.quotes q
        where q.client_id = c.id
          and ((q.status = 'approved' and not coalesce(starts_with(q.source_id, 'ghl:'), false))
               or (q.status in ('sent', 'changes_requested')
                   and coalesce(q.valid_until, (coalesce(q.sent_at, q.updated_at) at time zone z.tz)::date + 30) >= z.today)))
     and not exists (
       select 1 from public.quotes q
        where q.client_id = c.id and q.status <> 'draft'
          and greatest(q.sent_at, case when q.status = 'lost' then q.updated_at end) > p_now - interval '182 days')
$$;

-- As in 202612010001001_cf_ghl_import.sql, with one more kind of call, close_deals, so the quotes
-- stay GoHighLevel's deals and no more, and a deal's quote it archived comes back when the deal does
-- (what's new is the close_deals kind and the lines about v_gone / gone_from_ghl):
/**
 * Up to 500 rows of one kind for p_company, each with its source_id ("cf:…" or "ghl:…"):
 *   clients         id (the client already here it is, when the plan found one), display_name,
 *                   company_name, phone, email, notes, lead_source, status (lead, active, archived),
 *                   tags, sms_opt_out, email_opt_out, created_on, custom {cf_id, ghl_contact_id, cf_date_added},
 *                   property {line1, line2, city, region, postal_code};
 *   quotes          client_id, title, status (draft, sent, approved, lost), cf_status, brand,
 *                   created_on, pipeline_stage, lines [{name, description, quantity, unit_price}];
 *   jobs            client_id, title, done_on, invoice_numbers, lines;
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
  v_out jsonb := '[]';
begin
  if p_kind not in ('clients', 'quotes', 'jobs', 'requests', 'close_requests', 'close_deals') then
    raise exception 'Bring in clients, quotes, jobs or requests' using errcode = '22023';
  end if;
  -- The leads still open come as one list, however many there are; the rest in batches.
  if jsonb_typeof(p_rows) is distinct from 'array' or (p_kind not in ('close_requests', 'close_deals') and jsonb_array_length(p_rows) > 500) then
    raise exception 'Bring in up to 500 at a time' using errcode = '22023';
  end if;
  if not exists (select 1 from public.companies where id = p_company) then
    raise exception 'Business not found' using errcode = 'P0002';
  end if;
  -- One import at a time for a business (the nightly one and one started by hand, say): the second
  -- waits for each batch of the first, then finds what it made by source ID instead of making it twice.
  perform pg_advisory_xact_lock(hashtextextended('import_cf_ghl:' || p_company::text, 0));
  perform set_config('crewtavo.quiet', 'on', true);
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
          if v_new then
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

notify pgrst, 'reload schema';
