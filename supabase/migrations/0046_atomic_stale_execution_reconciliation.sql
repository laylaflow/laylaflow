-- Fence node start and node-execution creation in one transaction. Without this
-- RPC, a worker could pass a lease check, lose its lease, then insert a running
-- node and call a provider after a recovery worker had already reclaimed it.
create or replace function public.begin_node_execution(
  p_execution_id text,
  p_node_execution_id text,
  p_node_id text,
  p_node_type text,
  p_node_input jsonb,
  p_worker_id uuid
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  affected integer;
begin
  if p_worker_id is null then return false; end if;

  update public.executions
  set current_node_id = p_node_id,
      updated_at = now()
  where id = p_execution_id
    and status = 'running'
    and worker_lease_id = p_worker_id;
  get diagnostics affected = row_count;
  if affected <> 1 then return false; end if;

  insert into public.node_executions(
    id, execution_id, node_id, node_type, status, input, output,
    started_at, retry_count, max_retries, worker_lease_id
  ) values (
    p_node_execution_id, p_execution_id, p_node_id, p_node_type, 'running',
    coalesce(p_node_input, '{}'::jsonb), '{}'::jsonb,
    now(), 0, 3, p_worker_id
  );

  return true;
end;
$$;

revoke all on function public.begin_node_execution(text, text, text, text, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.begin_node_execution(text, text, text, text, jsonb, uuid) to service_role;

-- Atomically reconcile a worker lease reclaimed after a stale heartbeat.
-- A persisted running node means its provider side effect may have happened;
-- mark the node and execution ambiguous/failed rather than executing it twice.
-- If no node is in flight, the caller may resume from durable checkpoints.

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

  select count(*), (array_agg(node_id order by started_at))[1]
    into running_node_count, first_running_node_id
  from public.node_executions
  where execution_id = p_execution_id
    and status = 'running';

  if running_node_count = 0 then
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
      -- This recovery path returns before the worker's normal finally block.
      -- Clear the reclaimed lease here so failed executions do not retain a
      -- live-looking owner/heartbeat indefinitely.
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
