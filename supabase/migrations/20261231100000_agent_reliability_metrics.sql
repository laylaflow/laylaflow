-- Read-only counts for the AI-agent reliability Prometheus gauges.
-- Rollback: drop function public.agent_reliability_metrics();
create or replace function public.agent_reliability_metrics()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'nodes_queued', (select count(*) from public.agent_orchestration_nodes where state = 'queued'),
    'nodes_running', (select count(*) from public.agent_orchestration_nodes where state = 'running'),
    'nodes_waiting_for_review', (select count(*) from public.agent_orchestration_nodes where state = 'waiting_for_review'),
    'nodes_waiting_for_credentials', (select count(*) from public.agent_orchestration_nodes where state = 'waiting_for_credentials'),
    'nodes_provider_outcome_unknown_24h', (select count(*) from public.agent_orchestration_nodes where state = 'provider_outcome_unknown' and finished_at >= now() - interval '24 hours'),
    'nodes_failed_24h', (select count(*) from public.agent_orchestration_nodes where state = 'failed' and finished_at >= now() - interval '24 hours'),
    'oldest_queued_seconds', (select coalesce(max(extract(epoch from (now() - created_at))), 0)::bigint from public.agent_orchestration_nodes where state = 'queued'),
    'expired_leases', (select count(*) from public.agent_orchestration_nodes where state = 'running' and lease_expires_at < now()),
    'runs_stale', (select count(*) from public.agent_runs where status = 'running' and started_at < now() - interval '60 minutes'),
    'proposals_pending', (select count(*) from public.agent_action_proposals where status = 'pending' and expires_at > now()),
    'proposals_overdue', (select count(*) from public.agent_action_proposals where status in ('pending', 'approved') and expires_at <= now()),
    'budget_reservations_stuck', (select count(*) from public.ai_budget_reservations where status = 'reserved' and created_at < now() - interval '2 hours')
  );
$$;

revoke all on function public.agent_reliability_metrics() from public, anon, authenticated;
grant execute on function public.agent_reliability_metrics() to service_role;
