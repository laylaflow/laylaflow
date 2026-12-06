-- Adds AI consumption, step health, integration error and credential health numbers to operational_metrics().
-- Every key from migration 0236 is kept exactly as it was; this only adds keys, so older code keeps working.
-- Supporting indexes keep the one-hour windows cheap as the tables grow.
--
-- Rollback: re-apply migration 0236 (restores the previous function body) and
--   drop index if exists public.idx_node_executions_started_at, public.idx_ai_budget_reservations_created_at;

create index if not exists idx_node_executions_started_at on public.node_executions (started_at desc);
create index if not exists idx_ai_budget_reservations_created_at on public.ai_budget_reservations (created_at desc);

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
    ),
    'ai_tokens_1h', (
      select coalesce(sum(coalesce(actual_tokens, 0)), 0)
      from public.ai_budget_reservations where created_at >= now() - interval '1 hour'
    ),
    'ai_cost_microusd_1h', (
      select coalesce(sum(coalesce(estimated_cost_microusd, 0)), 0)
      from public.ai_budget_reservations where created_at >= now() - interval '1 hour'
    ),
    'ai_completed_1h', (
      select count(*) from public.ai_budget_reservations
      where status = 'completed' and created_at >= now() - interval '1 hour'
    ),
    'ai_failed_1h', (
      select count(*) from public.ai_budget_reservations
      where status = 'failed' and created_at >= now() - interval '1 hour'
    ),
    'ai_outcome_unknown', (
      select count(*) from public.ai_budget_reservations
      where status = 'reserved' and provider_outcome = 'unknown'
    ),
    'steps_success_1h', (
      select count(*) from public.node_executions
      where status = 'success' and started_at >= now() - interval '1 hour'
    ),
    'steps_error_1h', (
      select count(*) from public.node_executions
      where status = 'error' and started_at >= now() - interval '1 hour'
    ),
    'step_retries_1h', (
      select coalesce(sum(retry_count), 0) from public.node_executions
      where started_at >= now() - interval '1 hour'
    ),
    'step_avg_duration_ms_1h', (
      select coalesce(round(avg(duration_ms)), 0) from public.node_executions
      where duration_ms is not null and started_at >= now() - interval '1 hour'
    ),
    'integration_steps_1h', (
      select coalesce(jsonb_agg(jsonb_build_object('integration', integration_id, 'error', errors, 'total', total)), '[]'::jsonb)
      from (
        select integration_id,
               count(*) filter (where status = 'error') as errors,
               count(*) as total
        from public.node_executions
        where integration_id is not null and started_at >= now() - interval '1 hour'
        group by integration_id
        order by errors desc, total desc
        limit 20
      ) per_integration
    ),
    'credentials_invalid', (select count(*) from public.credentials where is_valid = false),
    'credentials_refresh_failing', (select count(*) from public.credentials where token_refresh_error is not null)
  ) into result;

  return result;
end;
$$;

revoke all on function public.operational_metrics() from public, anon, authenticated;
grant execute on function public.operational_metrics() to service_role;
