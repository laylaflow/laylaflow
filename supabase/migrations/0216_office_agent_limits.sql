-- 0216_office_agent_limits.sql
-- Per-agent spending limits for the Virtual Office. An owner can give an AI Employee a monthly cost
-- limit and pick a cheaper fallback model. Spend is counted per agent per calendar month (UTC) from
-- calls the provider priced. Both tables are service-role only: the app reads and writes them through
-- the server, never from the browser.

create table if not exists public.office_agent_limits (
  agent_id text primary key references public.virtual_office_agents(id) on delete cascade,
  org_id text not null references public.organizations(id) on delete cascade,
  -- Millionths of a US dollar. Null means no limit.
  monthly_budget_microusd bigint check (monthly_budget_microusd is null or (monthly_budget_microusd >= 0 and monthly_budget_microusd <= 100000000000)),
  fallback_model text check (fallback_model is null or length(btrim(fallback_model)) between 1 and 120),
  updated_at timestamptz not null default now()
);

create index if not exists office_agent_limits_org_idx on public.office_agent_limits (org_id);

create table if not exists public.office_agent_spend (
  agent_id text not null references public.virtual_office_agents(id) on delete cascade,
  org_id text not null references public.organizations(id) on delete cascade,
  month_start date not null,
  cost_microusd bigint not null default 0 check (cost_microusd >= 0),
  calls integer not null default 0 check (calls >= 0),
  primary key (agent_id, month_start)
);

create index if not exists office_agent_spend_org_month_idx on public.office_agent_spend (org_id, month_start);

alter table public.office_agent_limits enable row level security;
alter table public.office_agent_spend enable row level security;
revoke all on public.office_agent_limits from anon, authenticated;
revoke all on public.office_agent_spend from anon, authenticated;

-- Add one priced call to an agent's month in a single statement, so two calls at once never lose a count.
create or replace function public.add_office_agent_spend(p_org_id text, p_agent_id text, p_month date, p_cost_microusd bigint)
returns void
language sql
security invoker
set search_path = public
as $$
  insert into public.office_agent_spend (agent_id, org_id, month_start, cost_microusd, calls)
  values (p_agent_id, p_org_id, p_month, greatest(p_cost_microusd, 0), 1)
  on conflict (agent_id, month_start)
  do update set cost_microusd = public.office_agent_spend.cost_microusd + greatest(excluded.cost_microusd, 0),
                calls = public.office_agent_spend.calls + 1;
$$;

revoke all on function public.add_office_agent_spend(text, text, date, bigint) from public, anon, authenticated;
grant execute on function public.add_office_agent_spend(text, text, date, bigint) to service_role;
