-- A lead sent in with the lead key (public.inbound_lead, 202612010011001_lead_keys.sql) now keeps the
-- name the person gave, so a call to the AI phone receptionist always ends up as someone the office
-- can send a quote to (Will's test call, 2026-12-14: he called from his own cell as "Ava Testwash",
-- the cell found his own client record, and the request was filed under "will mchugh" with the
-- caller's name nowhere but the call summary).
--
-- Until now the client was the one with that phone, else that email, whatever name was given, and a
-- client already here kept their name. Now the name given is compared with the client's
-- (private.lead_name_fit):
--   * The same person ("Kimberly K" and "Kim Known", "Will McHue" heard for "Will McHugh"): their
--     client, as before.
--   * The client is called by one name only ("Kim", "Smith") and it's the first or the family name
--     given (or nearly, as heard on a call): their client, now called by the fuller name given.
--   * No name given ("Unknown caller", "Customer", "Test", one letter, "?"): their client, as before.
--   * The client has no name of their own (made from a lead with only a phone or an email, so
--     called by it, or a placeholder such as "Blank" or "Customer"): their client, now called by
--     the name given.
--   * The same family name, another first name (a spouse calling about the same house), or only a
--     first name that isn't theirs: their client, and the caller is added to it as a contact
--     (client_contacts: name, phone, email) unless they're one already. The request's title ends
--     with the caller's name and its details start with it, so the office sees who called.
--   * Anyone else (another family name: a test call from the owner's phone, a tenant, a neighbour
--     using someone's phone): a new client with the name given, as a booking form does since
--     202612140004001_booking_form_client_needs_name.sql. Sharing the phone, the two show in
--     Clients → Duplicates for the office to merge if they're the same household, and the request's
--     details say whose number it is.
-- When several clients have the phone (or the email), the one whose name agrees is taken; with none
-- agreeing it goes as before (the email decides, else a new lead).
--
-- Email: a lead's email fills in its client's email when they have none; an email they have is never
-- changed. A caller added as a contact (the household) is someone else, so their email goes on the
-- contact only, never on the client.
--
-- The function's arguments and what it returns are as they were (plus 'caller_contact_id' and
-- 'name_fit'), so Zapier's leads (Facebook Lead Ads and the AI receptionist) need no change.
-- supabase/tests/lead_keys_test.sql covers it.

-- Whether a name's words (private.name_words) are no name at all: none ("?" has no letters), only
-- one-letter words ("K", "J S"), or only placeholder words ("Unknown caller", "Blank", "Customer",
-- "Test Client", "N/A", "No name").
create or replace function private.lead_blank_name(p_words text[]) returns boolean
language sql immutable parallel safe set search_path = '' as $$
  select coalesce(cardinality(p_words), 0) = 0
      or p_words <@ array['unknown', 'caller', 'lead', 'blank', 'customer', 'client', 'test', 'none', 'na', 'noname',
                          'no', 'not', 'given', 'name', 'new', 'anonymous']::text[]
      or not exists (select 1 from unnest(p_words) w where length(w) > 1)
$$;
comment on function private.lead_blank_name(text[]) is 'Whether a name''s words are no name: none, one letter each, or placeholders such as Unknown, Blank, Customer, Client, Test (private.lead_name_fit).';
revoke all on function private.lead_blank_name(text[]) from public;
grant execute on function private.lead_blank_name(text[]) to service_role;

-- How a name given with a lead fits a client's name (both read with private.name_words: lower-case,
-- letters only, without Jr/Sr/II/III/IV):
--   no_name    nothing was given that's a name (private.lead_blank_name)
--   unnamed    the client has no name of their own (none, an email, or a placeholder)
--   same       the same person: first names where one is the other or starts it, and family names
--              that agree (the same, one starts the other as an initial does, or nearly the same
--              spelling, as a name heard on a call can be); only a first name, the first names agree;
--              a client called by one name only, when it's the first name given (or starts it, or
--              nearly) or the family name given (or nearly)
--   household  the same family name but another first name, or only one name that isn't theirs
--   other      another family name: someone else
-- "Nearly" is pg_trgm's similarity of at least 0.4 ("mchue" and "mchugh").
create or replace function private.lead_name_fit(p_client_name text, p_given text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select case
    when private.lead_blank_name(n.g) then 'no_name'
    when coalesce(p_client_name, '') like '%@%' or private.lead_blank_name(n.c) then 'unnamed'
    when cardinality(n.c) = 1 then
      case when starts_with(n.g[1], n.c[1]) or starts_with(n.c[1], n.g[1])
                or extensions.similarity(n.g[1], n.c[1]) >= 0.4
                or n.c[1] = n.g[cardinality(n.g)]
                or (extensions.similarity(n.c[1], n.g[cardinality(n.g)]) >= 0.4
                    -- "Will" is not "Ava Williams": a short name that only starts a longer family name
                    and not (starts_with(n.g[cardinality(n.g)], n.c[1])
                             and length(n.g[cardinality(n.g)]) - length(n.c[1]) >= 3)) then 'same'
           else 'household' end
    when cardinality(n.g) = 1 then
      case when starts_with(n.g[1], n.c[1]) or starts_with(n.c[1], n.g[1]) then 'same' else 'household' end
    when not (n.g[cardinality(n.g)] = n.c[cardinality(n.c)]
              or starts_with(n.g[cardinality(n.g)], n.c[cardinality(n.c)])
              or starts_with(n.c[cardinality(n.c)], n.g[cardinality(n.g)])
              or extensions.similarity(n.g[cardinality(n.g)], n.c[cardinality(n.c)]) >= 0.4) then 'other'
    when starts_with(n.g[1], n.c[1]) or starts_with(n.c[1], n.g[1]) then 'same'
    else 'household'
  end
  from (select private.name_words(p_client_name) as c, private.name_words(p_given) as g) n
$$;
comment on function private.lead_name_fit(text, text) is 'How a name given with a lead fits a client''s name: no_name, unnamed, same, household or other (public.inbound_lead).';
revoke all on function private.lead_name_fit(text, text) from public;
grant execute on function private.lead_name_fit(text, text) to service_role;

create or replace function public.inbound_lead(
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
  -- The name the person gave: not one when it's an email, has no letters, or is a placeholder.
  v_given text := nullif(left(btrim(coalesce(p_name, '')), 200), '');
  v_title text := left(coalesce(nullif(btrim(p_title), ''), v_source_name || ' lead'), 200);
  v_details text := nullif(left(p_details, 8000), '');
  v_answers jsonb := case when jsonb_typeof(p_answers) = 'object' then p_answers else '{}' end;
  v_client uuid;
  v_by_email uuid;
  v_client_name text;
  v_fit text := 'no_name';
  v_other_name text;
  v_contact uuid;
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
  if v_given ~ '@' or v_given !~ '[[:alpha:]]' or private.lead_name_fit('Someone Else', v_given) = 'no_name' then
    v_given := null;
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

  -- By phone (its last 10 digits): of the clients with it, the one whose name agrees with the name
  -- given, else the only one. Live (not archived) clients are looked at first, so an old archived
  -- copy of the same person doesn't stop the match; archived ones only when nobody live has it.
  if length(v_digits) >= 10 then
    select array_agg(c.id order by c.created_at, c.id) into v_ids from public.clients c
     where c.company_id = p_company and c.status <> 'archived' and c.phone is not null
       and right(regexp_replace(c.phone, '\D', '', 'g'), 10) = v_digits;
    if coalesce(cardinality(v_ids), 0) = 0 then
      select array_agg(c.id order by c.created_at, c.id) into v_ids from public.clients c
       where c.company_id = p_company and c.status = 'archived' and c.phone is not null
         and right(regexp_replace(c.phone, '\D', '', 'g'), 10) = v_digits;
    end if;
    if v_given is not null then
      select c.id into v_client from public.clients c
       where c.id = any(v_ids) and private.lead_name_fit(c.display_name, v_given) = 'same'
       order by c.created_at, c.id limit 1;
    end if;
    if v_client is null and cardinality(v_ids) = 1 then v_client := v_ids[1]; end if;
  end if;
  -- Then by email, the same way: when the phone found nobody, or found someone else entirely.
  if v_email is not null and (v_client is null
      or (v_given is not null and private.lead_name_fit((select display_name from public.clients where id = v_client), v_given) = 'other')) then
    select array_agg(c.id order by c.created_at, c.id) into v_ids from public.clients c
     where c.company_id = p_company and c.status <> 'archived' and private.email_key(c.email) = v_email;
    if coalesce(cardinality(v_ids), 0) = 0 then
      select array_agg(c.id order by c.created_at, c.id) into v_ids from public.clients c
       where c.company_id = p_company and c.status = 'archived' and private.email_key(c.email) = v_email;
    end if;
    if v_given is not null then
      select c.id into v_by_email from public.clients c
       where c.id = any(v_ids) and private.lead_name_fit(c.display_name, v_given) = 'same'
       order by c.created_at, c.id limit 1;
    end if;
    if v_by_email is null and cardinality(v_ids) = 1 then v_by_email := v_ids[1]; end if;
    if v_by_email is not null then v_client := v_by_email; end if;
  end if;

  -- Whether the client found is the person who got in touch.
  if v_client is not null then
    select display_name into v_client_name from public.clients where id = v_client;
    if v_given is not null then v_fit := private.lead_name_fit(v_client_name, v_given); end if;
    if v_fit = 'other' then
      -- Someone else on their phone or email: a client of their own (Clients → Duplicates pairs them).
      v_other_name := v_client_name;
      v_client := null;
    end if;
  end if;
  v_matched := v_client is not null;

  if not v_matched then
    insert into public.clients (company_id, status, display_name, email, phone, lead_source)
    values (p_company, 'lead', left(coalesce(v_given, v_email, nullif(btrim(p_phone), ''), 'Lead'), 200), v_email,
            nullif(left(btrim(p_phone), 30), ''), v_source_name)
    returning id into v_client;
  else
    update public.clients set lead_source = v_source_name where id = v_client and nullif(btrim(lead_source), '') is null;
    if v_fit = 'unnamed' then
      update public.clients set display_name = v_given where id = v_client;
    elsif v_fit = 'same' and cardinality(private.name_words(v_client_name)) = 1 and cardinality(private.name_words(v_given)) >= 2 then
      -- Called by one name only ("Kim"), and the fuller name given is theirs ("Kim Known").
      update public.clients set display_name = v_given where id = v_client;
    end if;
    -- An email fills in one they don't have; one they have is never changed. A household caller's
    -- email is theirs, not the client's: it goes on their contact only.
    if v_email is not null and v_fit <> 'household' then
      update public.clients set email = v_email where id = v_client and nullif(btrim(email), '') is null;
    end if;
    if v_fit = 'household' then
      -- The caller as a contact on the client, once.
      select cc.id into v_contact from public.client_contacts cc
       where cc.client_id = v_client and private.lead_name_fit(cc.name, v_given) = 'same'
       order by cc.created_at limit 1;
      if v_contact is null then
        insert into public.client_contacts (company_id, client_id, name, email, phone, role, notify_email, notify_sms)
        values (p_company, v_client, v_given, v_email, nullif(left(btrim(p_phone), 30), ''), 'Got in touch (' || v_source_name || ')',
                v_email is not null, false)
        returning id into v_contact;
      elsif v_email is not null then
        update public.client_contacts set email = v_email where id = v_contact and nullif(btrim(email), '') is null;
      end if;
      v_title := left(v_title, 170) || ' - ' || left(v_given, 27);
      v_details := left('Caller: ' || v_given || ' (a contact on ' || v_client_name || '''s record)' || coalesce(E'\n' || v_details, ''), 8000);
      v_answers := v_answers || jsonb_build_object('Caller', v_given);
    end if;
  end if;
  if v_other_name is not null then
    v_details := left(coalesce(v_details || E'\n', '') || 'Same phone or email as ' || v_other_name
                      || ', already a client. If they''re the same household, merge them in Clients → Duplicates.', 8000);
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
  values (p_company, v_client, v_property, 'web_form', v_source, v_title, v_details, v_answers, p_brand, 'inbound', null)
  returning id, number into v_request, v_number;

  return jsonb_build_object('request_id', v_request, 'client_id', v_client, 'property_id', v_property, 'number', v_number,
                            'duplicate', false, 'matched', v_matched, 'new_property', v_new_property,
                            'caller_contact_id', v_contact, 'name_fit', v_fit);
end $$;
comment on function public.inbound_lead(uuid, text, text, text, jsonb, text, text, text, text, jsonb, text) is 'A lead sent in with the lead key (routes/leadsInbound.ts): its client (by phone then email, when the name given agrees; another person''s name makes a contact or a client of their own) and request, once per lead id. The server''s alone.';
revoke execute on function public.inbound_lead(uuid, text, text, text, jsonb, text, text, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.inbound_lead(uuid, text, text, text, jsonb, text, text, text, text, jsonb, text) to service_role;

notify pgrst, 'reload schema';
