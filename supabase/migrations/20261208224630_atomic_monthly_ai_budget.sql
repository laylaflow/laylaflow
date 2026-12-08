-- Enforce the plan's monthly AI token cap in the same transaction as the daily reservation.
-- The existing daily reservation RPC takes a FOR UPDATE lock on org_ai_budgets(org_id).
-- This wrapper retains that lock while it totals monthly reservations, so concurrent requests
-- for one organization cannot both consume the same remaining monthly allowance.
--
-- Rollback: drop the 8-argument wrapper, then re-grant EXECUTE on the 6-argument wrapper and
-- reserve_ai_run_budget to service_role. The application must be rolled back with the migration.

revoke all on function public.reserve_ai_run_budget(text,text,integer)
  from public, anon, authenticated, service_role;
revoke all on function public.reserve_ai_run_budget_with_attribution(text,text,integer,text,text,text)
  from public, anon, authenticated, service_role;

create or replace function public.reserve_ai_run_budget_with_attribution(
  p_org_id text,
  p_run_id text,
  p_requested_tokens integer,
  p_operation text,
  p_monthly_limit bigint,
  p_monthly_since timestamptz,
  p_provider text,
  p_model text
)
returns table(allowed boolean, daily_limit bigint, used_tokens bigint, remaining_tokens bigint, reason text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reservation record;
  v_monthly_used bigint;
  v_used_before bigint;
begin
  if p_operation is null
    or char_length(p_operation) not between 1 and 80
    or p_operation ~ '[[:cntrl:]]'
    or (p_provider is not null and (char_length(p_provider) not between 1 and 80 or p_provider ~ '[[:cntrl:]]'))
    or (p_model is not null and (char_length(p_model) not between 1 and 120 or p_model ~ '[[:cntrl:]]')) then
    raise exception 'invalid AI usage attribution';
  end if;
  if p_monthly_since is null or p_monthly_since > now() then
    raise exception 'invalid monthly AI budget window';
  end if;
  if p_monthly_limit is not null and p_monthly_limit < 0 then
    raise exception 'invalid monthly AI budget limit';
  end if;

  -- This call acquires the per-organization budget row lock and performs the daily reservation.
  -- PostgreSQL retains that row lock until this wrapper's transaction commits or rolls back.
  select * into v_reservation
  from public.reserve_ai_run_budget(p_org_id, p_run_id, p_requested_tokens);
  if v_reservation.allowed is null then
    raise exception 'AI budget reservation returned no result';
  end if;

  if not v_reservation.allowed then
    return query select false, v_reservation.daily_limit, v_reservation.used_tokens,
      v_reservation.remaining_tokens, 'daily_budget'::text;
    return;
  end if;

  if p_monthly_limit is not null then
    select coalesce(sum(case when r.status = 'completed' then coalesce(r.actual_tokens, 0) else r.reserved_tokens end), 0)::bigint
      into v_monthly_used
    from public.ai_budget_reservations r
    where r.org_id = p_org_id and r.created_at >= p_monthly_since;

    if v_monthly_used > p_monthly_limit then
      v_used_before := greatest(0, v_monthly_used - p_requested_tokens);
      delete from public.ai_budget_reservations
      where org_id = p_org_id and run_id = p_run_id and status = 'reserved';
      if not found then
        raise exception 'monthly-denied AI reservation could not be rolled back';
      end if;
      return query select false, p_monthly_limit, v_used_before,
        greatest(0, p_monthly_limit - v_used_before), 'monthly_plan'::text;
      return;
    end if;
  end if;

  update public.ai_budget_reservations
    set operation = p_operation,
        provider = p_provider,
        model = p_model
  where org_id = p_org_id and run_id = p_run_id and status = 'reserved';
  if not found then
    raise exception 'AI budget reservation attribution target was not found';
  end if;

  return query select v_reservation.allowed, v_reservation.daily_limit,
    v_reservation.used_tokens, v_reservation.remaining_tokens, null::text;
end;
$$;

revoke all on function public.reserve_ai_run_budget_with_attribution(text,text,integer,text,bigint,timestamptz,text,text)
  from public, anon, authenticated;
grant execute on function public.reserve_ai_run_budget_with_attribution(text,text,integer,text,bigint,timestamptz,text,text)
  to service_role;

comment on function public.reserve_ai_run_budget_with_attribution(text,text,integer,text,bigint,timestamptz,text,text)
  is 'Atomically reserves daily and plan-monthly AI token budgets, retaining the organization lock through both checks and attribution.';
