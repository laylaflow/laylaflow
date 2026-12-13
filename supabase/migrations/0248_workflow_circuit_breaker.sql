-- Workflow circuit breaker: switch a workflow off when its automatic runs keep failing.
--
-- This migration was applied to production on 2026-12-06 (recorded there as
-- "0239_workflow_circuit_breaker"; renamed 0248 here because 0239 is already taken by
-- 0239_proposal_approver_still_authorized) but its file was never committed, so a database rebuilt from this folder lacked the
-- columns and the function. This file recreates it from the live definition. Every
-- statement is idempotent: running it on production changes nothing.
--
-- Rollback note: drop function public.trip_workflow_circuit_breaker(integer, integer, numeric);
-- then drop the three columns below (paused_reason is shared with nothing else on workflows).

alter table public.workflows
  add column if not exists paused_by_breaker boolean not null default false,
  add column if not exists breaker_cleared_at timestamptz,
  add column if not exists paused_reason text;

comment on column public.workflows.paused_by_breaker is
  'True when the circuit breaker, not a person or the plan, switched the workflow off.';
comment on column public.workflows.breaker_cleared_at is
  'When a person last switched the workflow on or off. Runs that finished before this are ignored by the breaker.';

create or replace function public.trip_workflow_circuit_breaker(
  p_window_minutes integer default 15,
  p_failure_threshold integer default 5,
  p_min_failure_ratio numeric default 0.8
)
returns table(tripped_workflow_id text, tripped_org_id text, failed_runs integer, completed_runs integer)
language plpgsql
security definer
set search_path to 'public'
as $function$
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
    select e.workflow_id as wf,
           (count(*) filter (where e.status in ('failed', 'timeout')))::integer as failed_count,
           (count(*) filter (where e.status = 'completed'))::integer as completed_count
    from public.executions e
    join public.workflows w on w.id = e.workflow_id
    where w.is_active
      and e.status in ('failed', 'timeout', 'completed')
      and e.dead_letter_reason is null
      and e.triggered_by in ('schedule', 'webhook', 'event', 'form', 'chat', 'api')
      and e.finished_at is not null
      and e.finished_at >= now() - make_interval(mins => p_window_minutes)
      and e.finished_at > coalesce(w.breaker_cleared_at, '-infinity'::timestamptz)
    group by e.workflow_id
  ),
  over_limit as (
    select r.wf, r.failed_count, r.completed_count
    from recent r
    where r.failed_count >= p_failure_threshold
      and r.failed_count::numeric / (r.failed_count + r.completed_count) >= p_min_failure_ratio
  ),
  tripped as (
    update public.workflows w
      set is_active = false,
          paused_by_breaker = true,
          paused_reason = 'Switched off automatically: ' || o.failed_count || ' of the last '
            || (o.failed_count + o.completed_count) || ' automatic runs failed in the past '
            || p_window_minutes || ' minutes. Fix the cause, then switch it back on.',
          updated_at = now()
    from over_limit o
    where w.id = o.wf and w.is_active
    returning w.id as wf, w.project_id as project_id
  )
  select t.wf, p.org_id::text, o.failed_count, o.completed_count
  from tripped t
  join over_limit o on o.wf = t.wf
  left join public.projects p on p.id = t.project_id;
end;
$function$;

revoke all on function public.trip_workflow_circuit_breaker(integer, integer, numeric) from public, anon, authenticated;
grant execute on function public.trip_workflow_circuit_breaker(integer, integer, numeric) to service_role;
