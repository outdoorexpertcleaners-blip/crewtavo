-- Zelle as a payment method of its own. Clients pay by Zelle often enough that recording it as
-- "Bank transfer" or "Other" hid how the money came in; the office records it from Record payment
-- (and AI assistants from record_payment), and the invoice, Finance, Payouts and the Client Hub
-- show it as "Zelle".
--
-- Only the list of allowed methods changes: every payment already recorded keeps its method.

alter table public.payments drop constraint payments_method_check;
alter table public.payments add constraint payments_method_check
  check (method in ('card', 'ach', 'cash', 'check', 'zelle', 'other'));
