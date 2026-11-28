-- Aggregate dashboard execution statistics in Postgres. This avoids transferring
-- every recent execution row to the application while preserving all-time totals.

create or replace function public.get_org_execution_stats(
  p_org_id text,
  p_since timestamptz,
  p_day_start timestamptz
)
returns table(
  total_executions bigint,
  success_count bigint,
  failures_today bigint,
  daily_volume jsonb
)
language sql
stable
security definer
set search_path = public
as $$
  with all_scoped as (
    select e.created_at, e.status
    from public.executions e
    join public.projects p on p.id = e.project_id
    where p.org_id = p_org_id
  ),
  recent as (
    select created_at, status
    from all_scoped
    where created_at >= p_since
  ),
  daily as (
    select (created_at at time zone 'UTC')::date as day, count(*)::bigint as executions
    from recent
    group by 1
  )
  select
    (select count(*)::bigint from all_scoped) as total_executions,
    (select count(*) filter (where status = 'completed')::bigint from all_scoped) as success_count,
    (select count(*) filter (where status = 'failed' and created_at >= p_day_start)::bigint from all_scoped) as failures_today,
    coalesce(
      (select jsonb_agg(jsonb_build_object('day', day, 'executions', executions) order by day) from daily),
      '[]'::jsonb
    ) as daily_volume;
$$;

revoke all on function public.get_org_execution_stats(text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.get_org_execution_stats(text, timestamptz, timestamptz) to service_role;
