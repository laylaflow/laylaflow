-- Office circuit breaker: an error burst pauses the office automatically.
--
-- When most of an office's recent runs fail (a revoked key, a broken
-- integration, a bad prompt), every new run burns AI tokens and provider calls
-- for nothing. This pauses the office (virtual_office_state.paused, which every
-- run start already respects) with a visible reason, and a person resumes it
-- once the cause is fixed.
--
-- Rules, enforced inside the RPC:
--   * only runs that finished inside the window count;
--   * the breaker trips when at least p_failure_threshold runs failed AND
--     failed / (failed + completed) >= p_min_failure_ratio;
--   * runs that finished before the last manual resume are ignored, so
--     resuming never re-trips on the same old failures;
--   * an already-paused office is left alone (no overwrite of a manual pause).

alter table public.virtual_office_state
  add column if not exists paused_reason text,
  add column if not exists paused_at timestamptz,
  add column if not exists paused_by_breaker boolean not null default false,
  add column if not exists breaker_cleared_at timestamptz;

comment on column public.virtual_office_state.paused_reason is
  'Why the office is paused when the circuit breaker paused it; null for a manual pause.';
comment on column public.virtual_office_state.paused_by_breaker is
  'True when the circuit breaker, not a person, paused the office.';
comment on column public.virtual_office_state.breaker_cleared_at is
  'When a person last resumed the office. Runs that finished before this are ignored by the breaker.';

create or replace function public.trip_office_circuit_breaker(
  p_window_minutes integer default 15,
  p_failure_threshold integer default 5,
  p_min_failure_ratio numeric default 0.8
)
returns table (tripped_org_id text, failed_runs integer, completed_runs integer)
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  if p_window_minutes is null or p_window_minutes < 1 then p_window_minutes := 15; end if;
  if p_window_minutes > 1440 then p_window_minutes := 1440; end if;
  if p_failure_threshold is null or p_failure_threshold < 2 then p_failure_threshold := 5; end if;
  if p_min_failure_ratio is null or p_min_failure_ratio <= 0 or p_min_failure_ratio > 1 then p_min_failure_ratio := 0.8; end if;

  return query
  with recent as (
    select r.org_id as org,
           (count(*) filter (where r.status = 'failed'))::integer as failed_count,
           (count(*) filter (where r.status = 'completed'))::integer as completed_count
    from public.virtual_office_runs r
    left join public.virtual_office_state st on st.org_id = r.org_id
    where r.status in ('failed', 'completed')
      and r.finished_at is not null
      and r.finished_at >= now() - make_interval(mins => p_window_minutes)
      and r.finished_at > coalesce(st.breaker_cleared_at, '-infinity'::timestamptz)
    group by r.org_id
  ),
  over_limit as (
    select rc.org, rc.failed_count, rc.completed_count
    from recent rc
    where rc.failed_count >= p_failure_threshold
      and rc.failed_count::numeric / (rc.failed_count + rc.completed_count) >= p_min_failure_ratio
  ),
  tripped as (
    insert into public.virtual_office_state as s (org_id, paused, paused_reason, paused_at, paused_by_breaker, updated_at)
    select o.org, true,
           'Paused automatically: ' || o.failed_count || ' of the last ' || (o.failed_count + o.completed_count)
             || ' runs failed in the past ' || p_window_minutes
             || ' minutes. Fix the cause, then resume the office.',
           now(), true, now()
    from over_limit o
    on conflict (org_id) do update
      set paused = true,
          paused_reason = excluded.paused_reason,
          paused_at = now(),
          paused_by_breaker = true,
          updated_at = now()
      where s.paused = false
    returning s.org_id as org
  )
  select o.org, o.failed_count, o.completed_count
  from over_limit o
  join tripped t on t.org = o.org;
end;
$$;

revoke all on function public.trip_office_circuit_breaker(integer, integer, numeric) from public, anon, authenticated;
grant execute on function public.trip_office_circuit_breaker(integer, integer, numeric) to service_role;
