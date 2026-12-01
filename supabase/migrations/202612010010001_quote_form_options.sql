-- The website quote form, ready to take Customer Factor's place on the business's website
-- (Settings → Online booking; the form's page is apps/web/src/features/booking/BookingFormPage.tsx).
--
-- 1. How a form looks on a website: intake_forms.look, a small JSON object of
--      accent   the buttons' and picked choices' color, like "#005DC8" (none: the app's green)
--      font     one of the fonts in packages/core/src/forms.ts FORM_FONTS, loaded from Google Fonts
--               on the form's page only when picked (none: the app's own font)
--      header   a short line under the form's name ("We'll get back to you within 24 hours.")
--    Anything else in it is ignored (core formLook reads it). It's edited on the form's Edit screen.
--
-- 2. Three new kinds of question (no column: they're questions like any other, in
--    intake_forms.questions, packages/core/src/forms.ts): "How did you hear about us?" (heard_about,
--    its answer becomes a new client's lead source), "What would you like cleaned?" (services, what's
--    ticked names the request) and residential or commercial (client_type). Each is in the form's
--    own list of choices, which the owner edits.
--
-- 3. The live washing form (Outdoor Expert Cleaners' "Free Pressure Washing Quote", link
--    washing-quote) gets them now, so it's ready to go on the website: blue #005DC8 and Jost like the
--    website, the 24-hour line, the three questions (any it already asks as one of these kinds is
--    left as it is; one it already asks as a plain question with the same wording, like "How did
--    you hear about us?", is turned into the new kind in place when it's a pick-one or tick-boxes
--    question, else left alone, so nothing is asked twice). Only that one form of that one business: anywhere else this changes nothing.
--
-- supabase/tests/quote_form_options_test.sql covers it.

alter table public.intake_forms
  add column look jsonb not null default '{}' check (jsonb_typeof(look) = 'object' and length(look::text) <= 2000);
comment on column public.intake_forms.look is 'How the form looks on a website: {accent "#RRGGBB", font (one of core FORM_FONTS), header (a short line)}. Read by core formLook.';

do $$
declare
  v_form uuid;
  v_questions jsonb;
  v_services jsonb := jsonb_build_object(
    'key', 'what_would_you_like_cleaned', 'label', 'What would you like cleaned?', 'type', 'services', 'required', true,
    'options', jsonb_build_array('House washing', 'Roof cleaning', 'Driveway & sidewalks', 'Patio / pool deck', 'Windows', 'Gutters', 'Fence / deck', 'Other'));
  v_kind jsonb := jsonb_build_object(
    'key', 'residential_or_commercial', 'label', 'Is this a home or a business?', 'type', 'client_type', 'required', true,
    'options', jsonb_build_array('Residential', 'Commercial'));
  v_heard jsonb := jsonb_build_object(
    'key', 'how_did_you_hear_about_us', 'label', 'How did you hear about us?', 'type', 'heard_about', 'required', true,
    'options', jsonb_build_array('Google', 'Facebook', 'Referral from a friend', 'Yard sign', 'Truck', 'Repeat customer', 'Nextdoor', 'Other'));
  v_has_services boolean;
  v_has_kind boolean;
  v_has_heard boolean;
  v_keys text[];
  v_same_services boolean;
  v_same_kind boolean;
  v_same_heard boolean;
begin
  select f.id, coalesce(f.questions, '[]') into v_form, v_questions
    from public.intake_forms f join public.companies c on c.id = f.company_id
   where c.slug = 'outdoor-expert-cleaners' and f.slug = 'washing-quote';
  if v_form is null then
    return;
  end if;

  -- A question the form already asks with the same meaning ("How did you hear about us?", "What
  -- would you like cleaned?", "Residential or commercial?") isn't asked twice. A plain pick-one
  -- (choice) or tick-boxes (multi_choice) question of the right shape becomes the new kind in place,
  -- keeping its key, wording and required setting (its old answers still read the same). Any other
  -- question with that meaning (a typed answer, say) is left as it is, and the new kind is not added;
  -- the owner can change it on the form's Edit screen.
  with qs as (
    select q, ord,
           case
             when lower(q ->> 'label') ~ 'hear about|heard about|find us|found us' then 'heard_about'
             when lower(q ->> 'label') ~ '(like|want|need)[^?]*clean|which services' then 'services'
             when lower(q ->> 'label') ~ 'residential|commercial' then 'client_type'
           end as kind
      from jsonb_array_elements(v_questions) with ordinality as t(q, ord)
  ), ranked as (
    select q, ord, kind, row_number() over (partition by kind order by ord) as n from qs
  )
  select coalesce(jsonb_agg(
           case
             when kind is null or n > 1 or q ->> 'type' in ('services', 'client_type', 'heard_about')
                  or exists (select 1 from qs s where s.q ->> 'type' = ranked.kind) then q
             when kind = 'heard_about' and q ->> 'type' = 'choice' then q || jsonb_build_object('type', 'heard_about', 'options', v_heard -> 'options')
             when kind = 'services' and q ->> 'type' = 'multi_choice' then q || jsonb_build_object('type', 'services', 'options', v_services -> 'options')
             when kind = 'client_type' and q ->> 'type' = 'choice' then q || jsonb_build_object('type', 'client_type', 'options', v_kind -> 'options')
             else q
           end order by ord), '[]'::jsonb),
         coalesce(bool_or(kind = 'services'), false),
         coalesce(bool_or(kind = 'client_type'), false),
         coalesce(bool_or(kind = 'heard_about'), false)
    into v_questions, v_same_services, v_same_kind, v_same_heard
    from ranked;

  select bool_or(q ->> 'type' = 'services'), bool_or(q ->> 'type' = 'client_type'), bool_or(q ->> 'type' = 'heard_about'), array_agg(q ->> 'key')
    into v_has_services, v_has_kind, v_has_heard, v_keys
    from jsonb_array_elements(v_questions) q;
  v_keys := coalesce(v_keys, '{}');
  v_has_services := coalesce(v_has_services, false) or v_same_services;
  v_has_kind := coalesce(v_has_kind, false) or v_same_kind;
  v_has_heard := coalesce(v_has_heard, false) or v_same_heard;
  -- A key the form already uses for something else gets "_2", as the form editor would.
  if v_services ->> 'key' = any (v_keys) then v_services := jsonb_set(v_services, '{key}', to_jsonb((v_services ->> 'key') || '_2')); end if;
  if v_kind ->> 'key' = any (v_keys) then v_kind := jsonb_set(v_kind, '{key}', to_jsonb((v_kind ->> 'key') || '_2')); end if;
  if v_heard ->> 'key' = any (v_keys) then v_heard := jsonb_set(v_heard, '{key}', to_jsonb((v_heard ->> 'key') || '_2')); end if;

  -- What to clean and home or business first, the form's own questions after, how they heard last.
  update public.intake_forms
     set questions = (case when coalesce(v_has_services, false) then '[]'::jsonb else jsonb_build_array(v_services) end)
                     || (case when coalesce(v_has_kind, false) then '[]'::jsonb else jsonb_build_array(v_kind) end)
                     || v_questions
                     || (case when coalesce(v_has_heard, false) then '[]'::jsonb else jsonb_build_array(v_heard) end),
         look = look || jsonb_build_object('accent', '#005DC8', 'font', 'Jost', 'header', 'We''ll get back to you within 24 hours.'),
         updated_at = now()
   where id = v_form;
end $$;

notify pgrst, 'reload schema';
