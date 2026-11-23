-- Serialize monthly plan-cap checks and token reservations in one transaction.
-- A separate get_ai_month_usage read can race: concurrent requests may all pass
-- the same remaining balance before any of them writes a reservation.
create or replace function public.reserve_ai_run_budget_with_monthly_cap(
  p_org_id text,
  p_run_id text,
  p_requested_tokens integer,
  p_operation text,
  p_provider text,
  p_model text,
  p_monthly_limit bigint,
  p_month_start timestamptz
)
returns table(
  allowed boolean,
  daily_limit bigint,
  used_tokens bigint,
  remaining_tokens bigint,
  monthly_limit_reached boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_monthly_used bigint;
  v_reservation record;
begin
  if p_org_id is null or p_org_id = '' or p_run_id is null or p_run_id = '' then
    raise exception 'invalid AI budget identity';
  end if;
  if p_monthly_limit is not null and p_monthly_limit < 0 then
    raise exception 'invalid monthly AI token limit';
  end if;
  if p_month_start is null
    or p_month_start <> date_trunc('month', p_month_start at time zone 'UTC') at time zone 'UTC' then
    raise exception 'monthly AI budget boundary must be the first instant of a UTC month';
  end if;

  -- All governed reservations for one organization/month serialize here,
  -- including unlimited-plan calls, so a concurrent plan transition cannot
  -- interleave an unlocked reservation with a capped reservation.
  perform pg_advisory_xact_lock(hashtextextended(
    'laylaflow-ai-monthly:' || p_org_id || ':' ||
    to_char(p_month_start at time zone 'UTC', 'YYYY-MM'),
    0
  ));

  if p_monthly_limit is not null then
    select coalesce(sum(
      case when r.status = 'completed'
        then coalesce(r.actual_tokens, 0)
        else r.reserved_tokens
      end
    ), 0)::bigint
      into v_monthly_used
      from public.ai_budget_reservations r
      where r.org_id = p_org_id
        and r.created_at >= p_month_start;

    if v_monthly_used + p_requested_tokens > p_monthly_limit then
      return query
        select false,
          p_monthly_limit,
          v_monthly_used,
          greatest(0, p_monthly_limit - v_monthly_used),
          true;
      return;
    end if;
  end if;

  -- The existing daily-budget row lock and attribution write remain the
  -- authoritative daily reservation path, nested in this same transaction.
  select * into v_reservation
    from public.reserve_ai_run_budget_with_attribution(
      p_org_id, p_run_id, p_requested_tokens, p_operation, p_provider, p_model
    );

  return query
    select v_reservation.allowed,
      v_reservation.daily_limit,
      v_reservation.used_tokens,
      v_reservation.remaining_tokens,
      false;
end;
$$;

revoke all on function public.reserve_ai_run_budget_with_monthly_cap(text,text,integer,text,text,text,bigint,timestamptz)
  from public, anon, authenticated;
grant execute on function public.reserve_ai_run_budget_with_monthly_cap(text,text,integer,text,text,text,bigint,timestamptz)
  to service_role;

comment on function public.reserve_ai_run_budget_with_monthly_cap(text,text,integer,text,text,text,bigint,timestamptz)
  is 'Atomically serializes monthly plan-cap checks with the existing daily AI budget reservation and provider/model attribution.';
