-- Operational metrics for the Prometheus scrape: one cheap, read-only call that
-- returns the queue and run health numbers an on-call person needs.
--
-- Counts come from the database, so every process (web, worker, a second
-- replica) reports the same truth, unlike in-process counters. Live counts use
-- the existing status indexes; "last hour" counts use idx_executions_updated_at
-- and only look at rows touched in that hour.

create or replace function public.operational_metrics()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;

  select jsonb_build_object(
    'executions_pending', (select count(*) from public.executions where status = 'pending'),
    'oldest_pending_seconds', (
      select coalesce(floor(extract(epoch from (now() - min(created_at)))), 0)
      from public.executions where status = 'pending'
    ),
    'executions_running', (select count(*) from public.executions where status = 'running'),
    'executions_waiting', (select count(*) from public.executions where status = 'waiting'),
    'executions_dead_lettered', (
      select count(*) from public.executions
      where dead_letter_reason is not null and status = 'failed'
    ),
    'executions_failed_1h', (
      select count(*) from public.executions
      where status = 'failed' and updated_at >= now() - interval '1 hour'
    ),
    'executions_completed_1h', (
      select count(*) from public.executions
      where status = 'completed' and updated_at >= now() - interval '1 hour'
    ),
    'executions_timed_out_1h', (
      select count(*) from public.executions
      where status = 'timeout' and updated_at >= now() - interval '1 hour'
    ),
    'auto_replays_24h', (
      select count(*) from public.executions
      where dead_letter_last_replay_at >= now() - interval '24 hours'
    ),
    'approvals_pending', (select count(*) from public.human_approvals where status = 'pending'),
    'approvals_overdue', (
      select count(*) from public.human_approvals
      where status = 'pending' and expires_at is not null and expires_at < now()
    ),
    'offices_paused', (select count(*) from public.virtual_office_state where paused),
    'offices_paused_by_breaker', (select count(*) from public.virtual_office_state where paused_by_breaker),
    'stale_running_executions', (
      select count(*) from public.executions
      where status = 'running' and worker_heartbeat_at < now() - interval '5 minutes'
    )
  ) into result;

  return result;
end;
$$;

revoke all on function public.operational_metrics() from public, anon, authenticated;
grant execute on function public.operational_metrics() to service_role;
