-- Customer Factor + GoHighLevel, mirrored every night as history to look at (Settings → Your data;
-- the files are read in packages/core/src/cfGhlImport.ts, the server applies them through
-- apps/api/src/routes/cfGhlImport.ts). import_cf_ghl takes the plan in batches and brings in
--   * clients: CF's customers (active), prospects (leads) and archived ones, and GHL's contacts who
--     aren't in CF (leads), each with a property, its CF ID, GHL contact ID and the day CF added it
--     (custom fields), and opted out of texts when GHL says they texted STOP;
--   * quotes: CF's estimates, a quote per person per day, as draft, sent, approved or lost;
--   * jobs: CF's past work, a completed job per person per day, with one completed visit;
--   * requests: GHL's open leads that have no quote yet, in their stage and brand.
--
-- It's a mirror. Each record keeps what it was made from as its source ID ("cf:C123" in a client's
-- custom_fields.source_id; "cf:est:C123:2026-11-25", "cf:job:…" or "ghl:opp:…" in source_id), so a
-- second night finds it, brings it up to date (a status CF changed, a prospect who became a
-- customer, an estimate accepted) and adds nothing twice. A client the app made itself and the
-- import only found (by phone, say) is linked, never rewritten: just its CF and GHL IDs are noted.
-- A quote the office has since converted, or a request it has taken on, is left as it is.
--
-- Nothing is sent, and nothing will be:
--   * Quiet (crewtavo.quiet, as Jobber's and Stripe's imports are): no activity, so no automation
--     runs (no quote follow-up, no review ask), no sequences, no booking notices, no accounting sync.
--   * A phone number brought in has no consent to texts recorded (20261113001760_text_consent.sql):
--     the import runs as the server, never as someone signed in, so the database doesn't stamp one.
--   * Its visits are finished history: they're kept off the business's Google Calendar too.
--   * Nobody in the office is told either: quote alerts, "this lead is yours" and referral progress
--     wait while it's quiet (below), and quotes come in with their status, not as drafts changed after.
--   * Its quotes can't be sent from the app (quote_send_problem below): they're CF's, already sent
--     or not from there. Copy one to a new quote to send it. Nor answered: the Client Hub never lists
--     or opens them, and only the import changes their status (cf_status_guard below).
--   * Its jobs don't make anyone "a past client gone quiet": re-engage emails go by visits made in
--     the app (private.inactive_clients below).
--   * No invoices or payments come in, so nothing can fall past due.
--   * Opted out in GHL (texts or email) is opted out here, for good.
--
-- An import key (Settings → Your data → Nightly import key) lets the office Mac's nightly script
-- bring the files in without anyone signed in. Only its hash is kept; the server checks it and can
-- only use it for this import, for its own business.
--
-- supabase/tests/cf_ghl_import_test.sql covers it.

-- ---------------------------------------------------------------------------------------------
-- Where records came from
-- ---------------------------------------------------------------------------------------------

alter table public.requests add column source_id text check (length(source_id) between 1 and 100);
comment on column public.requests.source_id is 'What it was brought in from ("ghl:opp:<deal id>"), so a second import finds it.';
create unique index requests_source_idx on public.requests (company_id, source_id) where source_id is not null;

-- Clients keep theirs in custom_fields.source_id (core/customFields.ts RESERVED_FIELD_KEYS).
create index clients_import_source_idx on public.clients (company_id, (custom_fields ->> 'source_id')) where custom_fields ? 'source_id';

-- ---------------------------------------------------------------------------------------------
-- The nightly import key
-- ---------------------------------------------------------------------------------------------

create table public.import_keys (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null unique references public.companies (id) on delete cascade,
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  hint text not null check (length(hint) between 1 and 8),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
comment on table public.import_keys is 'The key the office Mac uses to bring in the nightly Customer Factor + GoHighLevel files: its SHA-256 hash and last 4 characters. Written only by the server.';
alter table public.import_keys enable row level security;
create policy import_keys_read on public.import_keys for select to authenticated using (private.has_role(company_id, '{owner}'));
revoke all on public.import_keys from anon, authenticated;
-- The owner sees that there is one, its last 4 characters and when it was last used; never its hash.
grant select (id, company_id, hint, created_by, created_at, last_used_at) on public.import_keys to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The fields that show where a record came from
-- ---------------------------------------------------------------------------------------------

create function private.cf_ghl_fields(p_company uuid) returns void
language sql security definer set search_path = '' as $$
  insert into public.custom_field_definitions (company_id, record_type, key, label, type, sort)
  select p_company, f.record_type, f.key, f.label, f.type,
         coalesce((select max(sort) + 1 from public.custom_field_definitions d where d.company_id = p_company and d.record_type = f.record_type), 0) + f.n
    from (values ('client', 'cf_id', 'Customer Factor ID', 'text', 0),
                 ('client', 'ghl_contact_id', 'GoHighLevel contact ID', 'text', 1),
                 ('client', 'cf_date_added', 'Added in Customer Factor', 'date', 2),
                 ('quote', 'cf_status', 'Customer Factor status', 'text', 0),
                 ('job', 'cf_invoice', 'Customer Factor invoice #', 'text', 0)) as f (record_type, key, label, type, n)
  on conflict (company_id, record_type, key) do nothing;
$$;
revoke all on function private.cf_ghl_fields(uuid) from public;

-- A record's lines as the import compares them: name, description, quantity, price, in order.
create function private.cf_ghl_lines(p_lines jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('name', left(l ->> 'name', 200), 'description', nullif(left(l ->> 'description', 1000), ''),
                                               'quantity', round(coalesce((l ->> 'quantity')::numeric, 1), 2), 'unit_price', round(coalesce((l ->> 'unit_price')::numeric, 0), 2)) order by n), '[]')
    from jsonb_array_elements(coalesce(p_lines, '[]')) with ordinality as x(l, n)
$$;
revoke all on function private.cf_ghl_lines(jsonb) from public;

-- ---------------------------------------------------------------------------------------------
-- The import
-- ---------------------------------------------------------------------------------------------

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
 * The server's (the API checks the owner, admin or import key first). Returns [{source_id, id,
 * new, changed}] or, for a row that couldn't be brought in, [{source_id, error}]; for
 * close_requests, {closed}.
 */
create function public.import_cf_ghl(p_company uuid, p_kind text, p_rows jsonb) returns jsonb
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
  v_out jsonb := '[]';
begin
  if p_kind not in ('clients', 'quotes', 'jobs', 'requests', 'close_requests') then
    raise exception 'Bring in clients, quotes, jobs or requests' using errcode = '22023';
  end if;
  -- The leads still open come as one list, however many there are; the rest in batches.
  if jsonb_typeof(p_rows) is distinct from 'array' or (p_kind <> 'close_requests' and jsonb_array_length(p_rows) > 500) then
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
          select id, status into v_id, v_old_status from public.quotes where company_id = p_company and source_id = r ->> 'source_id';
          v_new := not found;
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
                   custom_fields = q.custom_fields || jsonb_strip_nulls(jsonb_build_object('cf_status', nullif(r ->> 'cf_status', ''))),
                   sent_at = case when v_status <> 'draft' then coalesce(q.sent_at, private.jobber_noon(r ->> 'created_on'), now()) else q.sent_at end,
                   approved_at = case when v_status = 'approved' then coalesce(q.approved_at, private.jobber_noon(r ->> 'created_on'), now()) else q.approved_at end
             where q.id = v_id
               and (q.status, q.title, q.brand, q.pipeline_stage, q.custom_fields)
                   is distinct from (v_status, left(coalesce(nullif(btrim(r ->> 'title'), ''), q.title), 200), nullif(r ->> 'brand', ''), nullif(r ->> 'pipeline_stage', ''),
                                     q.custom_fields || jsonb_strip_nulls(jsonb_build_object('cf_status', nullif(r ->> 'cf_status', ''))));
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

-- ---------------------------------------------------------------------------------------------
-- Imported history is never sent
-- ---------------------------------------------------------------------------------------------

-- As in 20261113001640_schedule_dates.sql, and a quote brought in from Customer Factor can't be sent:
-- it's CF's record, already sent or not from there.
create or replace function public.quote_send_problem(p_quote uuid) returns text
language sql stable security invoker set search_path = '' as $$
  select coalesce(
    (select 'This quote is Customer Factor history, so it can''t be sent from here. Copy it to a new quote to send it.'
       from public.quotes q where q.id = p_quote and starts_with(q.source_id, 'cf:')),
    (select private.schedule_date_problem(q.payment_schedule, private.company_today(q.company_id))
       from public.quotes q where q.id = p_quote and q.payment_schedule is not null and q.status not in ('approved', 'converted')))
$$;

-- As in 20261031000230_automated_campaign_fixes.sql, but a visit brought in from Customer Factor
-- (its job's source_id "cf:job:…") doesn't count: "Re-engage past clients" goes by work done in the
-- app, so the import alone never makes anyone due an email.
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
          and (q.status = 'approved'
               or (q.status in ('sent', 'changes_requested')
                   and coalesce(q.valid_until, (coalesce(q.sent_at, q.updated_at) at time zone z.tz)::date + 30) >= z.today)))
     and not exists (
       select 1 from public.quotes q
        where q.client_id = c.id and q.status <> 'draft'
          and greatest(q.sent_at, case when q.status = 'lost' then q.updated_at end) > p_now - interval '182 days')
$$;

-- A quote brought in from Customer Factor is CF's record: only the import changes how it stands
-- (sent, approved, lost...). The office can still take one on (convert it to a job) or archive it,
-- and nothing else can answer it: not the Client Hub's approve, decline or ask-for-changes (the API
-- refuses those too), not an assistant, not anyone signed in.
create function private.cf_quote_status_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('crewtavo.quiet', true), '') <> 'on' and new.status not in ('converted', 'archived') then
    raise exception 'This quote is Customer Factor history, so it can''t be answered or changed here. Copy it to a new quote instead.' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function private.cf_quote_status_guard() from public;
create trigger cf_status_guard before update of status on public.quotes
  for each row when (starts_with(old.source_id, 'cf:') and new.status is distinct from old.status)
  execute function private.cf_quote_status_guard();

-- ---------------------------------------------------------------------------------------------
-- Quiet means no one is told
-- ---------------------------------------------------------------------------------------------

-- What's brought in already happened, so nobody hears about it as if it were news: these three run
-- on a status or salesperson changing, which an import does when CF's records move on (an estimate
-- accepted, a lead brought in). Imports run quiet (crewtavo.quiet); everything else is as it was.

-- As in 20261113001660_quote_alerts_skip_who_did_it.sql, and not while quiet.
create or replace function private.quote_alert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_over numeric;
  v_event text;
  v_client text;
  v_title text;
begin
  if coalesce(current_setting('crewtavo.quiet', true), '') = 'on' then
    return null;
  end if;
  v_event := case
    when new.status = 'sent' then 'sent'
    when new.status = 'changes_requested' then 'changes_requested'
    -- Converted straight from sent (the office heard yes another way) is approved too.
    when new.status in ('approved', 'converted') and old.status not in ('approved', 'converted') then 'approved'
  end;
  if v_event is null or new.is_template or new.client_id is null then
    return null;
  end if;
  v_over := private.quote_alert_over(new.company_id);
  if v_over is null or new.total < v_over then
    return null;
  end if;
  insert into public.quote_alerts (company_id, quote_id, event, total) values (new.company_id, new.id, v_event, new.total)
  on conflict do nothing;
  if not found then
    return null;
  end if;
  v_client := private.client_name(new.client_id);
  v_title := case v_event
    when 'sent' then format('Quote #%s for %s was sent to %s', new.number, private.money(new.total), v_client)
    when 'approved' then format('%s approved quote #%s for %s', v_client, new.number, private.money(new.total))
    else format('%s asked for changes to quote #%s for %s', v_client, new.number, private.money(new.total)) end;
  insert into public.notifications (company_id, user_id, kind, title, body, link)
  select new.company_id, u.user_id, 'quote', left(v_title, 300),
         left(format('%s. It''s at or above the %s you asked to hear about.', new.title, private.money(v_over)), 1000),
         '/quotes/' || new.id
  from (
    select m.user_id from public.memberships m
     where m.company_id = new.company_id and m.active and m.role in ('owner', 'admin')
    union
    select m.user_id from public.memberships m
     where m.company_id = new.company_id and m.active and m.user_id = new.salesperson_id
  ) u
  -- Not whoever did it: they know. (The client, in the Client Hub, is nobody here.)
  where u.user_id is distinct from (select auth.uid());
  return null;
end $$;

-- As in 20261110000200_sales_areas.sql (a request or quote handed to someone), and not while quiet.
create or replace function private.tell_assignee(p_company uuid, p_user uuid, p_kind text, p_title text, p_body text, p_link text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_user is null or p_user = (select auth.uid()) or coalesce(current_setting('crewtavo.quiet', true), '') = 'on' then
    return;
  end if;
  if not exists (select 1 from public.memberships m where m.company_id = p_company and m.user_id = p_user and m.active) then
    return;
  end if;
  insert into public.notifications (company_id, user_id, kind, title, body, link)
  values (p_company, p_user, p_kind, left(p_title, 300), nullif(p_body, ''), p_link);
end $$;

-- As in 20261031000110_referral_lost.sql, and not while quiet: a friend's history coming in isn't
-- their referral being won (a reward owed) or lost.
create or replace function private.referral_progress() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('crewtavo.quiet', true), '') = 'on' then
    return null;
  end if;
  if new.status is distinct from old.status then
    if new.status in ('approved', 'converted') then
      update public.referrals
         set status = 'won', lost_at = null,
             reward_status = case when reward_status = 'none' and no_reward_reason = 'lost' then 'pending' else reward_status end,
             no_reward_reason = case when reward_status = 'none' and no_reward_reason = 'lost' then null else no_reward_reason end
       where company_id = new.company_id and referred_client_id = new.client_id and status in ('new', 'quoted', 'lost');
    elsif new.status = 'sent' then
      update public.referrals
         set status = 'quoted', lost_at = null,
             reward_status = case when reward_status = 'none' and no_reward_reason = 'lost' then 'pending' else reward_status end,
             no_reward_reason = case when reward_status = 'none' and no_reward_reason = 'lost' then null else no_reward_reason end
       where company_id = new.company_id and referred_client_id = new.client_id and status in ('new', 'lost');
    elsif new.status = 'lost' then
      perform private.referral_mark_lost(new.company_id, new.client_id, null, new.id);
    end if;
  end if;
  return null;
end $$;

notify pgrst, 'reload schema';
