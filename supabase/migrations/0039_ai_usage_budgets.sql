-- Per-organization daily token budgets for all budgeted AI operations. Reservations use opaque run IDs so non-agent AI routes can share the same ledger.
-- Reservations are atomic under a row lock so concurrent requests cannot all
-- pass the same remaining budget. A failed run retains its reservation unless
-- finalization can establish actual usage; this intentionally fails closed.
create table if not exists public.org_ai_budgets (
  org_id text primary key references public.organizations(id) on delete cascade,
  daily_token_limit bigint not null default 1000000 check (daily_token_limit between 1000 and 1000000000),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.ai_budget_reservations (
  run_id text primary key,
  org_id text not null references public.organizations(id) on delete cascade,
  reserved_tokens integer not null check (reserved_tokens > 0),
  actual_tokens integer check (actual_tokens is null or actual_tokens >= 0),
  status text not null default 'reserved' check (status in ('reserved','completed','failed')),
  created_at timestamptz not null default now(),
  finalized_at timestamptz
);
create index if not exists idx_ai_budget_reservations_org_created
  on public.ai_budget_reservations (org_id, created_at desc);

alter table public.org_ai_budgets enable row level security;
alter table public.ai_budget_reservations enable row level security;
revoke all on public.org_ai_budgets from anon, authenticated;
revoke all on public.ai_budget_reservations from anon, authenticated;
grant all on public.org_ai_budgets to service_role;
grant all on public.ai_budget_reservations to service_role;

create or replace function public.reserve_ai_run_budget(p_org_id text, p_run_id text, p_requested_tokens integer)
returns table(allowed boolean, daily_limit bigint, used_tokens bigint, remaining_tokens bigint)
language plpgsql security definer set search_path = public
as $$
declare
  v_limit bigint;
  v_used bigint;
  v_existing text;
begin
  if p_requested_tokens is null or p_requested_tokens < 1 or p_requested_tokens > 327680 then
    raise exception 'invalid token reservation';
  end if;
  insert into public.org_ai_budgets (org_id) values (p_org_id) on conflict (org_id) do nothing;
  select b.daily_token_limit into v_limit from public.org_ai_budgets b where b.org_id = p_org_id for update;
  select r.status into v_existing from public.ai_budget_reservations r where r.run_id = p_run_id;
  if v_existing is not null then raise exception 'run budget already reserved'; end if;
  select coalesce(sum(case when r.status = 'completed' then coalesce(r.actual_tokens, 0) else r.reserved_tokens end), 0)
    into v_used from public.ai_budget_reservations r
    where r.org_id = p_org_id and r.created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  if v_used + p_requested_tokens > v_limit then
    return query select false, v_limit, v_used, greatest(0, v_limit - v_used);
    return;
  end if;
  insert into public.ai_budget_reservations (run_id, org_id, reserved_tokens) values (p_run_id, p_org_id, p_requested_tokens);
  return query select true, v_limit, v_used, greatest(0, v_limit - v_used - p_requested_tokens);
end;
$$;

create or replace function public.finalize_ai_run_budget(p_org_id text, p_run_id text, p_actual_tokens integer, p_status text)
returns boolean language plpgsql security definer set search_path = public
as $$
begin
  if p_status not in ('completed','failed') then raise exception 'invalid final status'; end if;
  update public.ai_budget_reservations
    set status = p_status,
        actual_tokens = case when p_status = 'completed' then greatest(0, coalesce(p_actual_tokens, 0)) else null end,
        finalized_at = now()
    where run_id = p_run_id and org_id = p_org_id and status = 'reserved';
  return found;
end;
$$;
revoke all on function public.reserve_ai_run_budget(text, text, integer) from public, anon, authenticated;
revoke all on function public.finalize_ai_run_budget(text, text, integer, text) from public, anon, authenticated;
grant execute on function public.reserve_ai_run_budget(text, text, integer) to service_role;
grant execute on function public.finalize_ai_run_budget(text, text, integer, text) to service_role;
comment on table public.ai_budget_reservations is 'Daily AI token-budget reservations; failed runs retain conservative reservations until the daily window rolls over.';

create or replace function public.get_ai_budget_usage(p_org_id text)
returns table(daily_token_limit bigint, used_tokens bigint, remaining_tokens bigint)
language plpgsql security definer set search_path = public
as $$
declare v_limit bigint; v_used bigint;
begin
  insert into public.org_ai_budgets (org_id) values (p_org_id) on conflict (org_id) do nothing;
  select b.daily_token_limit into v_limit from public.org_ai_budgets b where b.org_id = p_org_id;
  select coalesce(sum(case when r.status = 'completed' then coalesce(r.actual_tokens, 0) else r.reserved_tokens end), 0)
    into v_used from public.ai_budget_reservations r
    where r.org_id = p_org_id and r.created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  return query select v_limit, v_used, greatest(0, v_limit - v_used);
end;
$$;
revoke all on function public.get_ai_budget_usage(text) from public, anon, authenticated;
grant execute on function public.get_ai_budget_usage(text) to service_role;
