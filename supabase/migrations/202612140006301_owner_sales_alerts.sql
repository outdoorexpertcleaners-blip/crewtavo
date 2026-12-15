-- Owners hear by text and email when a client approves a quote or pays (packages/core/src/notifications.ts).
--
-- The office's "Tell the office when a quote is approved" and "... when an invoice is paid" rules
-- made a notification of kind quote / invoice, under "Other alerts", which goes to the bell and by
-- push only unless someone ticked Email or Text for it. So an owner without the app on their phone
-- heard nothing. Now those rules (and "a client asks for changes", "a payment is received") make
-- notifications of their own kinds (quote_approved, quote_changes, invoice_paid, payment_received:
-- core SALES_NOTICES) under a topic of their own, "sales" (Settings → Profile → Notifications:
-- "Approved quotes and payments"). It's on by email and push for everyone the rules notify, and by
-- text too for owners (core defaultNotificationPrefs, as the app works it out for someone who
-- hasn't chosen yet). Texts go to the mobile phone on the person's profile.
--
-- People who already chose keep hearing about these as they did: wherever they had "Other alerts",
-- they get "sales" too. Owners who already chose get it by email and text as well. Safe to run again.

-- As in 20261031000430_social_notifications.sql, with sales.
do $$
declare c text;
begin
  for c in select conname from pg_constraint where conrelid = 'public.notification_prefs'::regclass and contype = 'c' loop
    execute format('alter table public.notification_prefs drop constraint %I', c);
  end loop;
end $$;
alter table public.notification_prefs add constraint notification_prefs_topics_check check (
  email <@ array['schedule','client','equipment','subs','jobs','time','alerts','chat','hosting','reviews','social','sales']
  and sms <@ array['schedule','client','equipment','subs','jobs','time','alerts','chat','hosting','reviews','social','sales']
  and push <@ array['schedule','client','equipment','subs','jobs','time','alerts','chat','hosting','reviews','social','sales']
);
alter table public.notification_prefs alter column email set default '{schedule,jobs,hosting,reviews,social,sales}';
alter table public.notification_prefs alter column push set default '{schedule,client,equipment,subs,jobs,time,alerts,chat,hosting,reviews,social,sales}';

-- Says how many rows changed.
create or replace function private.backfill_sales_topic() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count integer := 0; v_more integer;
begin
  -- What they had for "Other alerts", they keep for these.
  update public.notification_prefs
     set email = case when 'alerts' = any (email) and not ('sales' = any (email)) then array_append(email, 'sales') else email end,
         sms = case when 'alerts' = any (sms) and not ('sales' = any (sms)) then array_append(sms, 'sales') else sms end,
         push = case when 'alerts' = any (push) and not ('sales' = any (push)) then array_append(push, 'sales') else push end
   where ('alerts' = any (email) and not ('sales' = any (email)))
      or ('alerts' = any (sms) and not ('sales' = any (sms)))
      or ('alerts' = any (push) and not ('sales' = any (push)));
  get diagnostics v_more = row_count;
  v_count := v_count + v_more;

  -- Owners: by email and text too.
  update public.notification_prefs p
     set email = case when 'sales' = any (p.email) then p.email else array_append(p.email, 'sales') end,
         sms = case when 'sales' = any (p.sms) then p.sms else array_append(p.sms, 'sales') end
   where (not ('sales' = any (p.email)) or not ('sales' = any (p.sms)))
     and exists (select 1 from public.memberships m
                  where m.company_id = p.company_id and m.user_id = p.user_id and m.role = 'owner' and m.active);
  get diagnostics v_more = row_count;
  return v_count + v_more;
end $$;
revoke all on function private.backfill_sales_topic() from public;
select private.backfill_sales_topic();
-- Run once above; not kept.
drop function if exists private.backfill_sales_topic();
