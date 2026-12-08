-- Persist the exact reason a DAG node was skipped so recorded execution replay
-- can explain branch decisions without re-evaluating conditions or executing nodes.
drop function if exists public.checkpoint_node_skipped(text, text, text, text, uuid);

create function public.checkpoint_node_skipped(
  p_execution_id text,
  p_node_execution_id text,
  p_node_id text,
  p_node_type text,
  p_worker_id uuid,
  p_skip_reason jsonb default null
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
    id, execution_id, node_id, node_type, status, input, output, error,
    started_at, finished_at, duration_ms, retry_count, max_retries, worker_lease_id
  ) values (
    p_node_execution_id, p_execution_id, p_node_id, p_node_type, 'skipped',
    '{}'::jsonb, '{}'::jsonb,
    coalesce(p_skip_reason, jsonb_build_object(
      'code', 'UPSTREAM_NODE_SKIPPED',
      'message', 'An upstream branch was not selected.'
    )),
    now(), now(), 0, 0, 0, p_worker_id
  );

  return true;
end;
$$;

revoke all on function public.checkpoint_node_skipped(text, text, text, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.checkpoint_node_skipped(text, text, text, text, uuid, jsonb) to service_role;
