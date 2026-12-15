-- A quote made with "New quote" takes on the client's one open request when it's sent.
--
-- The sales board shows a request as a lead (Inbound Lead and the other lead stages) while it's
-- New, Assessment booked or Assessment done, and a quote by its own status. A request only moves on
-- when a quote is made from it (Create quote on the request: services/sales.ts quoteFromRequest),
-- when a draft made by itself is sent (20261113001650_drafts_leave_requests.sql), or when its quote
-- becomes a job (convert_quote_to_job). A quote made with "New quote" (the client's page or the
-- Quotes page) has no request, so its client's lead card sat in Inbound Lead for ever, next to the
-- quote's own card in Quote Sent or Closed-Won.
--
-- Now, when such a quote stops being a draft (it's sent, the client asks for changes, it's
-- approved, or it's made straight into a job) and its client has exactly one open request, the
-- quote is for that request: it's linked, and the request becomes Quoted (or Converted, for a
-- quote made straight into a job), as if the quote had been made from it. With no open request
-- there's nothing to link; with two or more we can't tell which one it answers, so both stay as
-- they are for the office to sort out on the board. Nor when the quote is for one of the client's
-- properties and the request for another (a second address): that's a different job.
--
-- Left alone: a quote that already names a request (made from one: that request moved on when the
-- quote was made, or, for a draft made by itself, moves on with drafts_leave_requests), a template,
-- a change order (it's for a job, not a lead), a quote brought in from Jobber, Customer Factor or
-- GoHighLevel (source_id: it's history), and anything done while an import runs (crewtavo.quiet).
--
-- Only an update is covered: every quote is made as a draft (the app's New quote, the assistant's
-- create_quote, duplicate_quote, quoteFromRequest), and the imports that make quotes in another
-- status run quiet with a source_id. Existing quotes and requests aren't touched (no backfill).
--
-- The request's files and measurements go on the quote as they do for a quote made from it
-- (plan_files_follow_quote only runs when an update names request_id, and this one doesn't).
--
-- Named so it runs after the guards that can refuse the change (approval_guard, cf_status_guard;
-- triggers of one kind run in name order) and before the totals, deposit and schedule triggers,
-- which don't look at request_id. Updating the request runs nothing on quotes, so nothing loops.
--
-- supabase/tests/quote_claims_open_request_test.sql covers it.

create function private.quote_claims_open_request() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_request uuid;
  v_property uuid;
  v_open integer;
begin
  if coalesce(current_setting('crewtavo.quiet', true), '') = 'on' then
    return new;
  end if;
  select (array_agg(r.id))[1], (array_agg(r.property_id))[1], count(*) into v_request, v_property, v_open
    from public.requests r
   where r.company_id = new.company_id and r.client_id = new.client_id
     and r.status in ('new', 'assessment_scheduled', 'assessment_complete');
  if v_open <> 1 or (new.property_id is not null and v_property is not null and v_property <> new.property_id) then
    return new;
  end if;
  new.request_id := v_request;
  update public.requests r set status = case when new.status = 'converted' then 'converted' else 'quoted' end
   where r.id = v_request and r.company_id = new.company_id;
  update public.plan_files set quote_id = new.id
   where company_id = new.company_id and request_id = v_request and quote_id is null;
  update public.measurements set quote_id = new.id
   where company_id = new.company_id and request_id = v_request and quote_id is null;
  return new;
end $$;
revoke all on function private.quote_claims_open_request() from public;

create trigger claim_open_request before update of status on public.quotes
  for each row when (old.status = 'draft' and new.status in ('sent', 'changes_requested', 'approved', 'converted')
                     and new.request_id is null and new.client_id is not null
                     and not coalesce(new.is_template, false)
                     and new.change_order_for is null and new.source_id is null)
  execute function private.quote_claims_open_request();
