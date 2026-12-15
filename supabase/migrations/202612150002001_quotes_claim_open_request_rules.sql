-- A sent quote only takes an open request that's really waiting for it (follows
-- 202612150001001_quotes_claim_open_request.sql, which is already applied, so the function is
-- replaced here; the trigger is unchanged).
--
-- Two kinds of open request no longer count when we look for the client's one open request:
--   * one for the other brand: a Christmas-lights quote isn't the answer to a washing lead, or the
--     other way round. Only when both say which brand they are (requests.brand, quotes.brand); a
--     brand left blank means "work it out", so it doesn't rule anything out.
--   * one that already has another quote that's still alive (not lost or archived): a draft made
--     from the request with Create quote, or the assistant's, already answers it. Taking it here
--     would leave that quote's request pointing at a lead another quote has moved on.
-- Still exactly one request that counts, else nothing is linked. The property rule stays: a request
-- at another of the client's properties is another job.
--
-- packages/core/src/pipeline.ts onlyOpenRequest follows the same rules.
-- supabase/tests/quote_claims_open_request_test.sql covers it.

create or replace function private.quote_claims_open_request() returns trigger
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
     and r.status in ('new', 'assessment_scheduled', 'assessment_complete')
     and (r.brand is null or new.brand is null or r.brand = new.brand)
     and not exists (select 1 from public.quotes q2
                      where q2.request_id = r.id and q2.id <> new.id
                        and q2.status not in ('lost', 'archived'));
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
