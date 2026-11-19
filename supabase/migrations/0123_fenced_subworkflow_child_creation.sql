-- Serialize nested-child creation with parent cancellation. The parent row is
-- locked before the child insert, so cancellation cannot enumerate the tree
-- between a parent check and a late child commit.
create or replace function public.create_subworkflow_execution(
  p_execution_id text,
  p_workflow_id text,
  p_project_id text,
  p_workflow_version integer,
  p_workflow_definition jsonb,
  p_timeout_ms integer,
  p_created_by uuid,
  p_trigger_data jsonb,
  p_trigger_idempotency_key text,
  p_trigger_request_hash text,
  p_parent_execution_id text,
  p_parent_node_id text,
  p_parent_worker_id uuid
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  parent_row public.executions%rowtype;
  existing_id text;
  existing_hash text;
  inserted_id text;
begin
  if p_parent_execution_id is null
     or p_parent_node_id is null
     or p_parent_worker_id is null
     or p_trigger_idempotency_key is null
     or p_trigger_request_hash is null
     or p_trigger_request_hash !~ '^[a-f0-9]{64}$' then
    raise exception using errcode = '22023', message = 'SUBWORKFLOW_CREATE_ARGUMENTS_INVALID';
  end if;

  select * into parent_row
  from public.executions
  where id = p_parent_execution_id
  for update;

  if not found
     or parent_row.project_id <> p_project_id
     or parent_row.status <> 'running'
     or parent_row.worker_lease_id is distinct from p_parent_worker_id
     or parent_row.current_node_id is distinct from p_parent_node_id
     or not exists (
       select 1
       from public.node_executions node_row
       where node_row.execution_id = p_parent_execution_id
         and node_row.node_id = p_parent_node_id
         and node_row.status = 'running'
         and node_row.worker_lease_id = p_parent_worker_id
     ) then
    raise exception using errcode = '55000', message = 'SUBWORKFLOW_PARENT_LEASE_LOST';
  end if;

  select id, trigger_request_hash
  into existing_id, existing_hash
  from public.executions
  where workflow_id = p_workflow_id
    and trigger_idempotency_key = p_trigger_idempotency_key
  limit 1;

  if existing_id is not null then
    if existing_hash is distinct from p_trigger_request_hash then
      raise exception using errcode = '23505', message = 'IDEMPOTENCY_CONFLICT';
    end if;
    return existing_id;
  end if;

  begin
    insert into public.executions(
      id, workflow_id, project_id, workflow_version, workflow_definition,
      timeout_ms, trigger_idempotency_key, trigger_request_hash,
      parent_execution_id, parent_node_id, triggered_by, trigger_data,
      status, created_by
    ) values (
      p_execution_id, p_workflow_id, p_project_id, p_workflow_version, p_workflow_definition,
      p_timeout_ms, p_trigger_idempotency_key, p_trigger_request_hash,
      p_parent_execution_id, p_parent_node_id, 'sub_workflow', coalesce(p_trigger_data, '{}'::jsonb),
      'pending', p_created_by
    )
    returning id into inserted_id;
  exception when unique_violation then
    select id, trigger_request_hash
    into existing_id, existing_hash
    from public.executions
    where workflow_id = p_workflow_id
      and trigger_idempotency_key = p_trigger_idempotency_key
    limit 1;
    if existing_id is null then raise; end if;
    if existing_hash is distinct from p_trigger_request_hash then
      raise exception using errcode = '23505', message = 'IDEMPOTENCY_CONFLICT';
    end if;
    return existing_id;
  end;

  return inserted_id;
end;
$$;

revoke all on function public.create_subworkflow_execution(text,text,text,integer,jsonb,integer,uuid,jsonb,text,text,text,text,uuid) from public, anon, authenticated;
grant execute on function public.create_subworkflow_execution(text,text,text,integer,jsonb,integer,uuid,jsonb,text,text,text,text,uuid) to service_role;
