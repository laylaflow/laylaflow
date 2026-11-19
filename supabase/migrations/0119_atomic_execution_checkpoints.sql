-- Make node outcome + parent execution state one atomic, lease-fenced transition.
-- A false return must never leave a node checkpoint committed without its parent
-- context/status update. Locking the parent row first prevents lease replacement
-- between validation and both writes; unexpected parent-update failure raises so
-- PostgreSQL rolls the entire function statement back.
create or replace function public.checkpoint_node_success(
  p_execution_id text,
  p_node_execution_id text,
  p_worker_id uuid,
  p_output jsonb,
  p_context jsonb,
  p_duration_ms integer
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  execution_row public.executions%rowtype;
  affected integer;
begin
  select * into execution_row
  from public.executions
  where id = p_execution_id
  for update;

  if not found or execution_row.status <> 'running' then
    return false;
  end if;
  if p_worker_id is not null and execution_row.worker_lease_id is distinct from p_worker_id then
    return false;
  end if;

  update public.node_executions
  set status = 'success',
      output = coalesce(p_output, '{}'::jsonb),
      finished_at = now(),
      duration_ms = p_duration_ms
  where id = p_node_execution_id
    and execution_id = p_execution_id
    and status = 'running'
    and (p_worker_id is null or worker_lease_id = p_worker_id);
  get diagnostics affected = row_count;
  if affected <> 1 then
    return false;
  end if;

  update public.executions
  set context = coalesce(p_context, '{}'::jsonb),
      status = 'running',
      updated_at = now()
  where id = p_execution_id
    and status = 'running'
    and (p_worker_id is null or worker_lease_id = p_worker_id);
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception using
      errcode = '40001',
      message = 'CHECKPOINT_PARENT_UPDATE_FAILED';
  end if;

  return true;
end;
$$;

create or replace function public.fail_node_and_execution(
  p_execution_id text,
  p_node_execution_id text,
  p_worker_id uuid,
  p_node_error jsonb,
  p_output jsonb,
  p_duration_ms integer,
  p_execution_error jsonb
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  execution_row public.executions%rowtype;
  affected integer;
begin
  select * into execution_row
  from public.executions
  where id = p_execution_id
  for update;

  if not found or execution_row.status <> 'running' then
    return false;
  end if;
  if p_worker_id is not null and execution_row.worker_lease_id is distinct from p_worker_id then
    return false;
  end if;

  update public.node_executions
  set status = 'error',
      output = coalesce(p_output, '{}'::jsonb),
      error = p_node_error,
      finished_at = now(),
      duration_ms = p_duration_ms
  where id = p_node_execution_id
    and execution_id = p_execution_id
    and status = 'running'
    and (p_worker_id is null or worker_lease_id = p_worker_id);
  get diagnostics affected = row_count;
  if affected <> 1 then
    return false;
  end if;

  update public.executions
  set status = 'failed',
      error = p_execution_error,
      finished_at = now(),
      duration_ms = p_duration_ms,
      current_node_id = (
        select node_id
        from public.node_executions
        where id = p_node_execution_id
          and execution_id = p_execution_id
      )
  where id = p_execution_id
    and status = 'running'
    and (p_worker_id is null or worker_lease_id = p_worker_id);
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception using
      errcode = '40001',
      message = 'CHECKPOINT_PARENT_UPDATE_FAILED';
  end if;

  return true;
end;
$$;

revoke all on function public.checkpoint_node_success(text, text, uuid, jsonb, jsonb, integer) from public, anon, authenticated;
grant execute on function public.checkpoint_node_success(text, text, uuid, jsonb, jsonb, integer) to service_role;
revoke all on function public.fail_node_and_execution(text, text, uuid, jsonb, jsonb, integer, jsonb) from public, anon, authenticated;
grant execute on function public.fail_node_and_execution(text, text, uuid, jsonb, jsonb, integer, jsonb) to service_role;
