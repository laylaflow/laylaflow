-- 0191_retire_legacy_virtual_office.sql
-- Retire the previous Virtual Office schema before installing the rebuilt
-- floor-plan / node-engine schema in 0184-0186. Historical migration ledger
-- entries are intentionally retained; this migration supersedes their objects.

begin;

-- The legacy Office role guard lived on the shared agent delegation table.
-- Remove only the Office-specific trigger and role pointer; keep delegation
-- run history and all generic agent orchestration data.
drop trigger if exists agent_delegation_office_role_org_guard
  on public.agent_delegation_runs;
alter table if exists public.agent_delegation_runs
  drop column if exists office_role_id;

-- Remove routines owned by the retired Office implementation. These are
-- identified by their legacy names; shared agent execution tables remain.
do $$
declare
  r record;
begin
  for r in
    select p.proname, pg_get_function_identity_arguments(p.oid) as identity_args
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind in ('f', 'p')
      and p.proname = any (array[
        'cancel_virtual_office_run',
        'claim_virtual_office_run',
        'complete_agent_desk',
        'ensure_virtual_office_desks',
        'expire_stale_virtual_office_approvals',
        'heartbeat_virtual_office_run',
        'increment_virtual_office_webhook_trigger',
        'prevent_archiving_department_with_ai_roles',
        'provision_agent_desk',
        'publish_virtual_office_workflow',
        'resolve_virtual_office_approval',
        'sync_virtual_office_agent_department',
        'touch_virtual_office_department_updated_at',
        'touch_virtual_office_task_updated_at',
        'update_virtual_office_desk',
        'update_virtual_office_desk_department',
        'validate_agent_delegation_office_role_org',
        'validate_office_agent_role_hierarchy'
      ])
  loop
    execute format('drop routine if exists public.%I(%s) cascade',
      r.proname, r.identity_args);
  end loop;
end $$;

-- Drop both generations of legacy Office tables, including tables that may
-- exist only in older deployments. CASCADE is scoped to these Office tables.
drop table if exists
  public.office_agent_roles,
  public.office_workflow_nodes,
  public.office_node_connections,
  public.office_run_steps,
  public.virtual_office_agent_desks,
  public.virtual_office_approvals,
  public.virtual_office_data_store,
  public.virtual_office_departments,
  public.virtual_office_desk_events,
  public.virtual_office_desks,
  public.virtual_office_agents,
  public.virtual_office_knowledge_stations,
  public.virtual_office_notifications,
  public.virtual_office_rooms,
  public.virtual_office_run_steps,
  public.virtual_office_runs,
  public.virtual_office_schedules,
  public.virtual_office_state,
  public.virtual_office_tasks,
  public.virtual_office_templates,
  public.virtual_office_webhooks,
  public.virtual_office_workflows,
  public.virtual_offices
cascade;

commit;
