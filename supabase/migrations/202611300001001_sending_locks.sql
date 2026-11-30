-- Safety locks on texts and emails (Settings → Sending; packages/core/src/sending.ts).
--
-- companies.settings.sending holds each brand's mode ("test" or "live") and the test list:
--   {"washing": "test", "lights": "test", "test_emails": [...], "test_phones": [...]}
-- While a brand is in test mode the app texts and emails only the test list and the team. Anything
-- missing counts as test, so every business starts there and the owner switches each brand live.
--
-- 1. Every business gets the setting, in test mode, with Quo's test numbers (Apps → Quo, kept in
--    integrations.settings.test_numbers until now) as its test phones, so a test site that was
--    texting its test numbers keeps doing so. Quo's own copy is no longer read.
-- 2. Only the server changes it, through set_sending_settings (routes/sending.ts, with its checks:
--    owners and admins, a second yes to go live, never on a locked test site). Someone signed in
--    saving settings another way keeps settings.sending as it was, as marketing_settings_guard does
--    for settings.marketing.

update public.companies c
set settings = jsonb_set(
  coalesce(c.settings, '{}'),
  '{sending}',
  jsonb_build_object(
    'washing', 'test',
    'lights', 'test',
    'test_emails', '[]'::jsonb,
    'test_phones', coalesce((
      select jsonb_agg(n.value order by n.ordinality)
      from public.integrations i,
           jsonb_array_elements_text(case when jsonb_typeof(i.settings -> 'test_numbers') = 'array' then i.settings -> 'test_numbers' else '[]'::jsonb end) with ordinality n(value, ordinality)
      where i.company_id = c.id and i.provider = 'quo' and n.ordinality <= 10
    ), '[]'::jsonb)
  )
)
where jsonb_typeof(c.settings -> 'sending') is distinct from 'object';

create function private.sending_settings_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null or new.settings -> 'sending' is not distinct from old.settings -> 'sending' then
    return new;
  end if;
  new.settings := case when old.settings -> 'sending' is null then coalesce(new.settings, '{}') - 'sending'
    else jsonb_set(coalesce(new.settings, '{}'), '{sending}', old.settings -> 'sending') end;
  return new;
end $$;
revoke all on function private.sending_settings_guard() from public;
create trigger sending_settings_guard before update of settings on public.companies
  for each row execute function private.sending_settings_guard();

-- The server's way to change it: the keys given are merged into settings.sending, in one statement,
-- so a setting saved meanwhile isn't undone. Returns settings.sending as it is now. Only the server's
-- key may call it; nobody signed in can.
create function public.set_sending_settings(p_company uuid, p_sending jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_sending jsonb;
begin
  if jsonb_typeof(p_sending) is distinct from 'object' then
    raise exception 'Sending settings are a set of names and values.' using errcode = '22023';
  end if;
  update public.companies c
  set settings = jsonb_set(coalesce(c.settings, '{}'), '{sending}',
    (case when jsonb_typeof(c.settings -> 'sending') = 'object' then c.settings -> 'sending' else '{}'::jsonb end) || p_sending)
  where c.id = p_company
  returning c.settings -> 'sending' into v_sending;
  if not found then
    raise exception 'No such business.' using errcode = 'P0002';
  end if;
  return v_sending;
end $$;
revoke all on function public.set_sending_settings(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.set_sending_settings(uuid, jsonb) to service_role;

-- An automated campaign email held in test mode is recorded as skipped, not failed, so the
-- campaign's numbers don't show test mode as emails failing. begin_campaign_send treats skipped as it
-- does failed (only sent and sending count), so nothing else changes.
create or replace function public.finish_campaign_send(p_id bigint, p_status text, p_error text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_status is null or p_status not in ('sent', 'failed', 'skipped') then
    raise exception 'A send is sent, failed or skipped' using errcode = '22023';
  end if;
  update public.campaign_recipients
     set status = p_status,
         sent_at = case when p_status = 'sent' then now() else sent_at end,
         error = case when p_status = 'sent' then null else left(p_error, 1000) end
   where id = p_id and status = 'sending';
  return found;
end $$;
revoke execute on function public.finish_campaign_send(bigint, text, text) from public, anon, authenticated;
grant execute on function public.finish_campaign_send(bigint, text, text) to service_role;

notify pgrst, 'reload schema';
