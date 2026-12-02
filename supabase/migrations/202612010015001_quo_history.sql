-- Past texts brought in from Quo (Apps → Quo → "Bring in past texts", services/quoHistory.ts) are
-- kept with external_id "quo:<Quo's message id>", each on one client only. This index makes sure a
-- text is never kept twice, however often the import runs or if two runs overlap.
--
-- It's over the company and the id, not the client, so moving a client's texts to another client
-- (merge_clients, 20261106000100_client_merge.sql) can never trip over it: there's only ever one row
-- for each old text.
--
-- Only those rows: texts that came in or went out live keep Quo's or Twilio's id as it is, and the
-- same id is rightly on several clients (a number two clients share) and may already be on a client
-- twice (a webhook delivery tried again), so an index over every external_id could fail to build on
-- the live database. Nothing kept an id starting with "quo:" before this, so this one always builds.
-- The import checks the plain ids itself, so a text the app already has is never brought in again.

create unique index messages_quo_history_key on public.messages (company_id, external_id)
  where external_id like 'quo:%';

notify pgrst, 'reload schema';
