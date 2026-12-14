-- A booking form puts a booking on a client Crewtavo already has only when the name agrees too
-- (security review, 2026-12-02). Until now booking_form_client (20261103000100_booking_form_finds_clients.sql)
-- took the client with the same email or phone whatever name was typed, so a stranger who typed
-- someone's phone number had their booking put on that client's record.
--
-- Now the same email or phone finds a client only when their names agree (private.same_person_name):
-- the same last name, and first names where one is the other or starts it ("Jim" and "Jimmy",
-- "C. Vance" and "Cora Vance"). Anything else is a new lead, as when nothing matches. Sharing an
-- email or phone, the two show up in Clients → Duplicates (client_duplicates,
-- 20261106000100_client_merge.sql) for the office to merge when they are the same person.
--
-- Everything else about the function is as it was.

-- A name's words as they're compared: lower-case, letters only ("O'Brien" is obrien, "C." is c), and
-- without Jr, Sr, II, III or IV, so "Cora Vance Jr." still ends in vance.
create function private.name_words(p_name text) returns text[]
language sql immutable parallel safe set search_path = '' as $$
  select coalesce(array_agg(w order by n), '{}')
  from regexp_split_to_table(lower(trim(coalesce(p_name, ''))), '\s+') with ordinality as t(raw, n),
    lateral (select regexp_replace(t.raw, '[^[:alpha:]]', '', 'g') as w) x
  where x.w <> '' and x.w not in ('jr', 'sr', 'ii', 'iii', 'iv')
$$;

-- Whether two names are the same person's, as far as a form can tell: both have a first and a last
-- name, the last names are the same, and one first name is the other or starts it (a nickname that
-- isn't a short form, "Bill" for "William", doesn't count: that makes a new lead the office can merge).
create function private.same_person_name(p_a text, p_b text) returns boolean
language sql immutable parallel safe set search_path = '' as $$
  select coalesce(
    cardinality(n.a) >= 2 and cardinality(n.b) >= 2
      and n.a[cardinality(n.a)] = n.b[cardinality(n.b)]
      and (starts_with(n.a[1], n.b[1]) or starts_with(n.b[1], n.a[1])),
    false)
  from (select private.name_words(p_a) as a, private.name_words(p_b) as b) n
$$;

revoke all on function private.name_words(text) from public;
revoke all on function private.same_person_name(text, text) from public;
grant execute on function private.name_words(text), private.same_person_name(text, text) to service_role;

create or replace function public.booking_form_client(
  p_company uuid, p_name text, p_email text default null, p_phone text default null, p_address jsonb default '{}'
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  -- A whole address only, as emailKey() in packages/core/src/email.ts takes them.
  v_email text := (select k from private.email_key(p_email) k where k ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(k) <= 254);
  v_phone text := private.phone_e164(p_phone);
  v_line1 text := nullif(trim(p_address ->> 'line1'), '');
  v_client uuid;
  v_property uuid;
  v_matched boolean;
begin
  -- The same email or phone, and the same person's name: anyone can type someone's email or phone.
  select c.id into v_client
  from public.clients c
  where c.company_id = p_company
    and ((v_email is not null and private.email_key(c.email) = v_email) or (v_phone is not null and private.phone_e164(c.phone) = v_phone))
    and private.same_person_name(c.display_name, p_name)
  order by (v_email is not null and private.email_key(c.email) = v_email) desc, c.status = 'archived', c.created_at
  limit 1;
  v_matched := v_client is not null;

  if not v_matched then
    insert into public.clients (company_id, status, display_name, email, phone, lead_source)
    values (p_company, 'lead', left(trim(p_name), 200), nullif(left(trim(p_email), 254), ''), nullif(left(trim(p_phone), 30), ''), 'Website form')
    returning id into v_client;
  elsif v_line1 is not null then
    select p.id into v_property from public.properties p
    where p.client_id = v_client and lower(trim(p.line1)) = lower(v_line1)
    order by p.created_at limit 1;
  end if;

  if v_property is null and v_line1 is not null then
    insert into public.properties (company_id, client_id, line1, city, postal_code)
    values (p_company, v_client, left(v_line1, 200), nullif(left(trim(p_address ->> 'city'), 100), ''), nullif(left(trim(p_address ->> 'postal_code'), 12), ''))
    returning id into v_property;
    return jsonb_build_object('client_id', v_client, 'property_id', v_property, 'matched', v_matched, 'new_property', true);
  end if;
  return jsonb_build_object('client_id', v_client, 'property_id', v_property, 'matched', v_matched, 'new_property', false);
end $$;

revoke execute on function public.booking_form_client(uuid, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.booking_form_client(uuid, text, text, text, jsonb) to service_role;

notify pgrst, 'reload schema';
