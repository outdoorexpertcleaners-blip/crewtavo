-- Monthly sales goals and ad spend, for the owner's daily-glance home page
-- (apps/web/src/features/home/glance, packages/core/src/homeDashboard.ts).
--
-- sales_goals: what the business wants to sell in a month, per brand (washing or Christmas lights).
-- The owner changes them in Settings → Sales goals (or with the pencil on the home page's "This
-- month" card). A month with no row has no goal: the home page then shows what was sold and "Set a
-- goal". There's no season goal on purpose: the owner sets each month.
--
-- marketing_spend: what was spent on ads and marketing in a month, per brand and per source
-- (Facebook Ads, Yard signs, Google, Other, or a source name of the business's own, which should
-- match the lead source on its clients). Typed in by hand in Settings → Ad spend for now; a
-- Facebook Ads connection may fill it later. The home page divides it by the new customers won
-- that month: cost per customer.
--
-- Both are the owner's and admins' to change, and readable by whoever sees the business's numbers
-- (the "Finance and metrics" area, private.has_perm 'reports'), as the home page's sales tiles are.

create table public.sales_goals (
  company_id uuid not null references public.companies (id) on delete cascade,
  -- The month, as its first day.
  month date not null check (extract(day from month) = 1),
  brand text not null check (brand in ('washing', 'lights')),
  amount numeric(12, 2) not null check (amount >= 0),
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, month, brand)
);
comment on table public.sales_goals is 'What the business wants to sell each month, per brand (Settings → Sales goals). No row: no goal that month.';
select private.add_touch_triggers(array['sales_goals']);

create table public.marketing_spend (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  brand text not null check (brand in ('washing', 'lights')),
  source text not null check (length(trim(source)) between 1 and 60),
  amount numeric(12, 2) not null check (amount >= 0),
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, month, brand, source)
);
comment on table public.marketing_spend is 'Ad and marketing spend per month, brand and source, typed in by hand (Settings → Ad spend). The home page divides it by new customers won: cost per customer.';
create index marketing_spend_month_idx on public.marketing_spend (company_id, month);
select private.add_touch_triggers(array['marketing_spend']);

-- Who changed it last is whoever is signed in, whatever the browser sent.
create function private.stamp_updated_by() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_by := coalesce((select auth.uid()), new.updated_by);
  return new;
end $$;
create trigger stamp_updated_by before insert or update on public.sales_goals for each row execute function private.stamp_updated_by();
create trigger stamp_updated_by before insert or update on public.marketing_spend for each row execute function private.stamp_updated_by();

-- Read: anyone with the numbers (the "Finance and metrics" area) on the team. Write: owners and admins with it.
do $$
declare t text;
begin
  foreach t in array array['sales_goals', 'marketing_spend'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format($p$create policy %I on public.%I for select to authenticated
      using (private.has_role(company_id, '{owner,admin,office,estimator}') and private.has_perm(company_id, 'reports'))$p$, t || '_read', t);
    execute format($p$create policy %I on public.%I for insert to authenticated
      with check (private.has_role(company_id, '{owner,admin}') and private.has_perm(company_id, 'reports'))$p$, t || '_insert', t);
    execute format($p$create policy %I on public.%I for update to authenticated
      using (private.has_role(company_id, '{owner,admin}') and private.has_perm(company_id, 'reports'))
      with check (private.has_role(company_id, '{owner,admin}') and private.has_perm(company_id, 'reports'))$p$, t || '_update', t);
    execute format($p$create policy %I on public.%I for delete to authenticated
      using (private.has_role(company_id, '{owner,admin}') and private.has_perm(company_id, 'reports'))$p$, t || '_delete', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;
