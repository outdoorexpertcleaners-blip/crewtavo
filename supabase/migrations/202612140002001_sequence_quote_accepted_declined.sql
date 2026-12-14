-- Sequences can also start when a quote is accepted (quote.accepted) or declined (quote.declined),
-- say a thank-you and "here's what happens next" text, or a "what could we have done better?" one.
--
-- Nothing else changes in the database: sequences start from the activity feed like the others
-- (apps/api/src/services/sequences.ts startNew). A quote approved writes quote.approved and one
-- turned straight into a job quote.converted, which start quote.accepted; a quote marked lost writes
-- quote.lost, which starts quote.declined. private.emit writes nothing while crewtavo.quiet is on, so
-- imports start none, and sequence_runs' unique (sequence_id, subject_id) starts each once per quote.
-- A quote.sent follow-up already ends as soon as its quote is answered (core stillGoing).

alter table public.sequences drop constraint if exists sequences_trigger_check;
alter table public.sequences add constraint sequences_trigger_check
  check (trigger in ('request.created', 'quote.sent', 'quote.accepted', 'quote.declined', 'job.completed'));
