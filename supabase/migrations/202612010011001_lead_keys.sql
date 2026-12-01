-- Leads from Facebook Lead Ads, through Zapier (apps/api/src/routes/leadsInbound.ts): a Zap posts
-- each new lead to /api/leads/inbound with the business's lead key, and it comes in as a website
-- request does: a client (found, or a new lead), and a request in the brand's "Inbound" stage that
-- the office is told about the usual way.
--
-- lead_keys: the key, made like the nightly import and backup keys (only its SHA-256 hash and last 4
-- characters are kept, and only the server writes it), in a table of its own so no key opens another
-- key's routes. An owner or admin makes or turns it off (Settings → Online booking). It can only add
-- leads: it can't read anything.
--
-- inbound_lead: the client and the request, all of it or none, the server's alone.
--   * The same lead twice (Zapier retries, or a Zap replayed): Facebook's lead id is the request's
--     source_id ("lead:<id>"), so the second finds the first and makes nothing (duplicate = true).
--   * The client: the one with that phone (its last 10 digits), when only one has it; else the one
--     with that email, when only one has it; else a new lead with the lead's source ("Facebook").
--     A client already here keeps their name and details; one with no lead source gets this one.
--   * The property: theirs at that street, else a new one when a street was sent.
--   * The request: from an online form (source web_form, so "Tell the office about new online
--     requests" covers it), in the brand, at the Inbound stage. Not quiet: the activity it makes is
--     what any online request makes, so automations (all off for now) treat it the same.
--
-- supabase/tests/lead_keys_test.sql covers it.

create table public.lead_keys (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null unique references public.companies (id) on delete cascade,
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  hint text not null check (length(hint) between 1 and 8),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
comment on table public.lead_keys is 'The key Zapier uses to send in leads (Facebook Lead Ads): its SHA-256 hash and last 4 characters. Written only by the server.';
alter table public.lead_keys enable row level security;
create policy lead_keys_read on public.lead_keys for select to authenticated using (private.has_role(company_id, '{owner,admin}'));
revoke all on public.lead_keys from anon, authenticated;
-- Owners and admins see that there is one, its last 4 characters and when it was last used; never its hash.
grant select (id, company_id, hint, created_by, created_at, last_used_at) on public.lead_keys to authenticated;

create function public.inbound_lead(
  p_company uuid, p_name text, p_email text default null, p_phone text default null, p_address jsonb default '{}',
  p_brand text default null, p_lead_source text default 'Facebook', p_title text default null, p_details text default null,
  p_answers jsonb default '{}', p_external_id text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_source text := case when nullif(btrim(p_external_id), '') is not null then 'lead:' || left(btrim(p_external_id), 90) end;
  v_email text := (select k from private.email_key(p_email) k where k ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(k) <= 254);
  v_digits text := right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10);
  v_line1 text := nullif(btrim(p_address ->> 'line1'), '');
  v_source_name text := left(coalesce(nullif(btrim(p_lead_source), ''), 'Facebook'), 60);
  v_client uuid;
  v_property uuid;
  v_new_property boolean := false;
  v_matched boolean := false;
  v_request uuid;
  v_number bigint;
  v_ids uuid[];
begin
  if p_brand is null or p_brand not in ('washing', 'lights') then
    raise exception 'A lead is for washing or lights' using errcode = '22023';
  end if;
  if v_email is null and length(v_digits) < 7 then
    raise exception 'A lead needs a phone number or an email' using errcode = '22023';
  end if;
  if not exists (select 1 from public.companies where id = p_company) then
    raise exception 'Business not found' using errcode = 'P0002';
  end if;

  -- The same lead sent twice at once: the second waits, then finds the first.
  if v_source is not null then
    perform pg_advisory_xact_lock(hashtextextended('inbound_lead:' || p_company::text || ':' || v_source, 0));
    select id, client_id, property_id, number into v_request, v_client, v_property, v_number
      from public.requests where company_id = p_company and source_id = v_source;
    if v_request is not null then
      return jsonb_build_object('request_id', v_request, 'client_id', v_client, 'property_id', v_property, 'number', v_number,
                                'duplicate', true, 'matched', true, 'new_property', false);
    end if;
  end if;

  -- By phone (its last 10 digits) when only one client has it, then by email when only one has it.
  -- Live (not archived) clients are looked at first, so an old archived copy of the same person
  -- doesn't stop the match; an archived client is only used when nobody live has that phone/email.
  if length(v_digits) >= 10 then
    select array_agg(c.id) into v_ids from public.clients c
     where c.company_id = p_company and c.status <> 'archived' and c.phone is not null
       and right(regexp_replace(c.phone, '\D', '', 'g'), 10) = v_digits;
    if cardinality(v_ids) = 1 then v_client := v_ids[1];
    elsif coalesce(cardinality(v_ids), 0) = 0 then
      select array_agg(c.id) into v_ids from public.clients c
       where c.company_id = p_company and c.status = 'archived' and c.phone is not null
         and right(regexp_replace(c.phone, '\D', '', 'g'), 10) = v_digits;
      if cardinality(v_ids) = 1 then v_client := v_ids[1]; end if;
    end if;
  end if;
  if v_client is null and v_email is not null then
    select array_agg(c.id) into v_ids from public.clients c
     where c.company_id = p_company and c.status <> 'archived' and private.email_key(c.email) = v_email;
    if cardinality(v_ids) = 1 then v_client := v_ids[1];
    elsif coalesce(cardinality(v_ids), 0) = 0 then
      select array_agg(c.id) into v_ids from public.clients c
       where c.company_id = p_company and c.status = 'archived' and private.email_key(c.email) = v_email;
      if cardinality(v_ids) = 1 then v_client := v_ids[1]; end if;
    end if;
  end if;
  v_matched := v_client is not null;

  if not v_matched then
    insert into public.clients (company_id, status, display_name, email, phone, lead_source)
    values (p_company, 'lead', left(coalesce(nullif(btrim(p_name), ''), v_email, p_phone, 'Lead'), 200), v_email,
            nullif(left(btrim(p_phone), 30), ''), v_source_name)
    returning id into v_client;
  else
    update public.clients set lead_source = v_source_name where id = v_client and nullif(btrim(lead_source), '') is null;
  end if;

  if v_line1 is not null then
    select p.id into v_property from public.properties p
     where p.client_id = v_client and lower(regexp_replace(p.line1, '[^a-zA-Z0-9]', '', 'g')) = lower(regexp_replace(v_line1, '[^a-zA-Z0-9]', '', 'g'))
     order by p.created_at limit 1;
    if v_property is null then
      insert into public.properties (company_id, client_id, line1, city, region, postal_code)
      values (p_company, v_client, left(v_line1, 200), nullif(left(btrim(p_address ->> 'city'), 100), ''),
              nullif(left(btrim(p_address ->> 'region'), 50), ''), nullif(left(btrim(p_address ->> 'postal_code'), 12), ''))
      returning id into v_property;
      v_new_property := true;
    end if;
  else
    select p.id into v_property from public.properties p where p.client_id = v_client order by p.created_at, p.id limit 1;
  end if;

  insert into public.requests (company_id, client_id, property_id, source, source_id, title, details, answers, brand, stage, created_by)
  values (p_company, v_client, v_property, 'web_form', v_source, left(coalesce(nullif(btrim(p_title), ''), v_source_name || ' lead'), 200),
          nullif(left(p_details, 8000), ''), case when jsonb_typeof(p_answers) = 'object' then p_answers else '{}' end, p_brand, 'inbound', null)
  returning id, number into v_request, v_number;

  return jsonb_build_object('request_id', v_request, 'client_id', v_client, 'property_id', v_property, 'number', v_number,
                            'duplicate', false, 'matched', v_matched, 'new_property', v_new_property);
end $$;
comment on function public.inbound_lead(uuid, text, text, text, jsonb, text, text, text, text, jsonb, text) is 'A lead sent in with the lead key (routes/leadsInbound.ts): its client and request, once per lead id. The server''s alone.';
revoke execute on function public.inbound_lead(uuid, text, text, text, jsonb, text, text, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.inbound_lead(uuid, text, text, text, jsonb, text, text, text, text, jsonb, text) to service_role;

notify pgrst, 'reload schema';
