-- Each person's own home page: the order of its cards, the ones they've hidden (Customize on the
-- home page), and the brand switch they left it on (Both, Christmas Lights or Pressure Washing).
-- One row per person per business. It's nobody else's business: a person reads and writes only
-- their own row, and only in a business they're on the team of.
--
-- layout is {"order": ["today", "schedule", …], "hidden": ["kpis"]}; the app reads it with
-- packages/core/src/homeDashboard.ts readLayout, which drops cards it doesn't know and adds new ones,
-- so it needs no migration when cards change. No row: the usual layout, on Both.

create table public.home_layouts (
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  layout jsonb not null default '{}' check (jsonb_typeof(layout) = 'object' and length(layout::text) <= 4000),
  brand text not null default 'both' check (brand in ('both', 'washing', 'lights')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, user_id)
);
comment on table public.home_layouts is 'Each person''s home page: card order, hidden cards and brand switch (Customize). Only the person reads or writes their own.';
select private.add_touch_triggers(array['home_layouts']);

alter table public.home_layouts enable row level security;
create policy home_layouts_read on public.home_layouts for select to authenticated
  using (user_id = (select auth.uid()) and private.is_member(company_id));
create policy home_layouts_insert on public.home_layouts for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_member(company_id));
create policy home_layouts_update on public.home_layouts for update to authenticated
  using (user_id = (select auth.uid()) and private.is_member(company_id))
  with check (user_id = (select auth.uid()) and private.is_member(company_id));
create policy home_layouts_delete on public.home_layouts for delete to authenticated
  using (user_id = (select auth.uid()) and private.is_member(company_id));
revoke all on public.home_layouts from anon;
grant select, insert, update, delete on public.home_layouts to authenticated;
