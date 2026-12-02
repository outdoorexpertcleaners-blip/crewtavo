-- A lead brought in from GoHighLevel (a request whose source_id is "ghl:opp:<deal id>") follows
-- GHL's stage and brand each night while nobody has taken it on here (import_cf_ghl, last in
-- 202612010012001_cf_upcoming_jobs.sql: "Still a lead nobody has taken on here: where GHL has it
-- now"). But moving the lead's card on the sales board only changes its stage (and changing its
-- brand moves it to the other board), so it stayed "new", and the 10 PM import put it straight back
-- to GHL's stage and brand, every night. Found in the washing dry run (Dec 1, 2026).
--
-- Now a request remembers when its stage or brand was chosen here: by someone on the board or the
-- request page, or by the app itself (a sequence step, anything outside the import, which runs with
-- crewtavo.quiet on). From then on the import leaves that one alone; it still brings in GHL's
-- details. Choosing "Auto" for the stage (no stage) hands it back to GHL. A lead never touched here
-- keeps following GHL as before. Leads moved before this ran aren't known to have been moved: move
-- them once more.

alter table public.requests add column stage_set_here boolean not null default false;
alter table public.requests add column brand_set_here boolean not null default false;
comment on column public.requests.stage_set_here is
  'True once the stage was chosen in the app (not by the CF/GHL import; "Auto" clears it). The nightly import then leaves the stage as it is.';
comment on column public.requests.brand_set_here is
  'True once the brand was chosen in the app (not by the CF/GHL import). The nightly import then leaves the brand as it is.';

create function private.request_stage_owner() returns trigger
language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('crewtavo.quiet', true), '') = 'on' then
    -- The import (or another quiet bulk write) on a GHL lead: keep what was chosen here.
    if coalesce(starts_with(old.source_id, 'ghl:opp:'), false) then
      if old.stage_set_here then new.stage := old.stage; end if;
      if old.brand_set_here then new.brand := old.brand; end if;
      -- Nothing left to change: skip the write, so the import doesn't count it as updated (or touch
      -- updated_at) every night.
      if new is not distinct from old then
        return null;
      end if;
    end if;
    return new;
  end if;
  if new.stage is distinct from old.stage then
    new.stage_set_here := new.stage is not null;
  end if;
  if new.brand is distinct from old.brand then
    new.brand_set_here := true;
  end if;
  return new;
end $$;

-- Named to run before touch_updated_at (triggers of one kind run in name order), so a skipped write
-- leaves updated_at alone.
create trigger request_stage_owner before update of stage, brand on public.requests
  for each row execute function private.request_stage_owner();

notify pgrst, 'reload schema';
