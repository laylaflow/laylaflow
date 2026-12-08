-- Extend stale-worker recovery to recognize the explicit local pure-node
-- allowlist used by parallel fan-out. If every in-flight node is pure (or a
-- sub-workflow with its durable child already linked), recovery may safely
-- resume the same execution. Any mixed wave containing a provider/action node
-- remains ambiguous and fails closed.
create or replace function public.reconcile_stale_execution(
  p_execution_id text,
  p_worker_id uuid
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  execution_row public.executions%rowtype;
  running_node_count integer;
  unsafe_running_node_count integer;
  first_running_node_id text;
begin
  select * into execution_row
  from public.executions
  where id = p_execution_id
  for update;

  if not found
     or execution_row.status <> 'running'
     or execution_row.worker_lease_id is distinct from p_worker_id then
    return 'lease_lost';
  end if;

  select
    count(*),
    count(*) filter (
      where n.node_type not in ('sub_workflow', 'manual_trigger', 'webhook_trigger', 'trigger', 'formula', 'condition', 'merge', 'transform', 'set_variable', 'delay', 'wait')
         or (
           n.node_type = 'sub_workflow'
           and not exists (
             select 1
             from public.executions child
             where child.project_id = execution_row.project_id
               and child.parent_execution_id = p_execution_id
               and child.parent_node_id = n.node_id
           )
         )
    ),
    (array_agg(n.node_id order by n.started_at, n.id))[1]
  into running_node_count, unsafe_running_node_count, first_running_node_id
  from public.node_executions n
  where n.execution_id = p_execution_id
    and n.status = 'running';

  if running_node_count = 0 then
    return 'safe_to_resume';
  end if;

  if unsafe_running_node_count = 0 then
    update public.node_executions n
    set status = 'error',
        error = case
          when n.node_type = 'sub_workflow' then jsonb_build_object(
            'message', 'Parent worker stopped while waiting for its persisted child workflow. Recovery will reattach to the existing child execution.',
            'code', 'SUBWORKFLOW_PARENT_RECOVERY',
            'retryable', true,
            'outcome', 'child_persisted'
          )
          else jsonb_build_object(
            'message', 'Worker stopped during a deterministic local transform before its checkpoint was committed. No external provider write was started; the node is safe to recompute.',
            'code', 'PARALLEL_WAVE_INTERRUPTED_SAFE',
            'retryable', true,
            'outcome', 'not_committed'
          )
        end,
        finished_at = now(),
        duration_ms = case when n.started_at is null then null else greatest(0, (extract(epoch from (now() - n.started_at)) * 1000)::integer) end,
        worker_lease_id = null
    where n.execution_id = p_execution_id
      and n.status = 'running';

    return 'safe_to_resume';
  end if;

  update public.node_executions
  set status = 'error',
      error = jsonb_build_object(
        'message', 'Previous worker stopped while this node was executing. Provider outcome is ambiguous; automatic re-execution was blocked to prevent duplicate side effects.',
        'code', 'WORKER_CRASH_DURING_NODE',
        'retryable', false,
        'outcome', 'unknown'
      ),
      finished_at = now(),
      duration_ms = case when started_at is null then null else greatest(0, (extract(epoch from (now() - started_at)) * 1000)::integer) end
  where execution_id = p_execution_id
    and status = 'running';

  update public.executions
  set status = 'failed',
      error = jsonb_build_object(
        'message', 'Worker stopped during a node execution. The external provider outcome is unknown; inspect the node before explicitly retrying.',
        'code', 'WORKER_CRASH_DURING_NODE',
        'retryable', false,
        'outcome', 'unknown'
      ),
      current_node_id = first_running_node_id,
      finished_at = now(),
      duration_ms = case when started_at is null then null else greatest(0, (extract(epoch from (now() - started_at)) * 1000)::integer) end,
      worker_lease_id = null,
      worker_heartbeat_at = null,
      updated_at = now()
  where id = p_execution_id
    and status = 'running'
    and worker_lease_id = p_worker_id;

  if not found then
    return 'lease_lost';
  end if;

  return 'ambiguous_failed';
end;
$$;

revoke all on function public.reconcile_stale_execution(text, uuid) from public, anon, authenticated;
grant execute on function public.reconcile_stale_execution(text, uuid) to service_role;
