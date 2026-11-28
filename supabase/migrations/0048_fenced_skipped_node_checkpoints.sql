-- Skipped nodes are durable DAG checkpoints. Persist them only while the
-- caller still owns the running execution lease, in the same transaction as
-- the lease check, so stale workers cannot complete a DAG with stale skips.
create or replace function public.checkpoint_node_skipped(
  p_execution_id text,
  p_node_execution_id text,
  p_node_id text,
  p_node_type text,
  p_worker_id uuid
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  execution_row public.executions%rowtype;
begin
  if p_worker_id is null then return false; end if;

  select * into execution_row
  from public.executions
  where id = p_execution_id
  for update;

  if not found
     or execution_row.status <> 'running'
     or execution_row.worker_lease_id is distinct from p_worker_id then
    return false;
  end if;

  insert into public.node_executions(
    id, execution_id, node_id, node_type, status, input, output,
    started_at, finished_at, duration_ms, retry_count, max_retries, worker_lease_id
  ) values (
    p_node_execution_id, p_execution_id, p_node_id, p_node_type, 'skipped',
    '{}'::jsonb, '{}'::jsonb, now(), now(), 0, 0, 0, p_worker_id
  );

  return true;
end;
$$;

revoke all on function public.checkpoint_node_skipped(text, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.checkpoint_node_skipped(text, text, text, text, uuid) to service_role;
