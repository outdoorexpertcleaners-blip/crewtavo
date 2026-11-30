-- When a client was last active, by the real business dates, so the clients list can show only
-- those active in a date range (apps/web/src/features/clients/ClientsPage.tsx):
--   * a job: the day its last visit was done, else the day it was made;
--   * a quote: the day it was approved, else sent, else started (templates and archived ones aside);
--   * a request: the day it came in (archived ones aside);
--   * else the day the client was added.
-- The latest of these. Records brought in from Customer Factor and GoHighLevel keep their own days
-- in these columns (202612010001001_cf_ghl_import.sql); their updated_at is the night of the import,
-- so it's never used here.
--
-- A computed field on clients, as job_state is on jobs: lists select and filter it
-- (select=client_last_activity, client_last_activity=gte.…). It runs with the caller's access, so it
-- counts only the records they can see.
create function public.client_last_activity(c public.clients) returns timestamptz
language sql stable security invoker set search_path = '' as $$
  select greatest(
    c.created_at,
    (select max(coalesce((select max(v.completed_at) from public.visits v where v.job_id = j.id and v.status = 'completed'), j.created_at))
       from public.jobs j where j.client_id = c.id and j.status <> 'archived'),
    (select max(coalesce(q.approved_at, q.sent_at, q.created_at))
       from public.quotes q where q.client_id = c.id and not q.is_template and q.status <> 'archived'),
    (select max(r.created_at) from public.requests r where r.client_id = c.id and r.status <> 'archived')
  )
$$;
revoke execute on function public.client_last_activity(public.clients) from public, anon;
grant execute on function public.client_last_activity(public.clients) to authenticated, service_role;

-- Each client's quotes and requests, looked up for every client the list reads.
create index if not exists quotes_client_idx on public.quotes (client_id);
create index if not exists requests_client_idx on public.requests (client_id);

notify pgrst, 'reload schema';
