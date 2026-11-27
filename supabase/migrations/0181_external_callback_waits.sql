-- Durable external callback waits for long-running provider jobs.
-- The callback payload is stored encrypted by the application field codec.
create table if not exists public.external_callback_waits (
  id text primary key default ('ecw-' || replace(gen_random_uuid()::text, '-', '')),
  execution_id text not null references public.executions(id) on delete cascade,
  org_id text not null references public.organizations(id) on delete cascade,
  project_id text not null references public.projects(id) on delete cascade,
  node_id text not null,
  node_execution_id text not null references public.node_executions(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending' check (status in ('pending','received','completed','failed','expired')),
  callback_payload jsonb,
  expires_at timestamptz not null,
  callback_received_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (execution_id, node_execution_id)
);

create index if not exists external_callback_waits_expiry_idx
  on public.external_callback_waits (expires_at)
  where status = 'pending';

alter table public.external_callback_waits enable row level security;
revoke all on public.external_callback_waits from public, anon, authenticated;
grant all on public.external_callback_waits to service_role;

comment on table public.external_callback_waits is
  'Lease-fenced asynchronous external callback waits. token_hash is SHA-256 of the one-time callback token; callback_payload is application-encrypted.';

-- Pause only after the worker has atomically begun the async HTTP node.
create or replace function public.pause_execution_for_external_callback(
  p_execution_id text,
  p_node_execution_id text,
  p_node_id text,
  p_node_type text,
  p_node_input jsonb,
  p_org_id text,
  p_worker_id uuid,
  p_token_hash text,
  p_expires_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  execution_row public.executions%rowtype;
  node_row public.node_executions%rowtype;
  project_org_id text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  if p_worker_id is null or p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('error', 'invalid_callback_token');
  end if;
  if p_expires_at is null or p_expires_at <= now() or p_expires_at > now() + interval '24 hours' then
    return jsonb_build_object('error', 'invalid_callback_expiry');
  end if;

  select * into execution_row from public.executions where id = p_execution_id for update;
  if not found then return jsonb_build_object('error', 'execution_not_found'); end if;
  if execution_row.status <> 'running'
     or execution_row.current_node_id is distinct from p_node_id
     or execution_row.worker_lease_id is distinct from p_worker_id then
    return jsonb_build_object('error', 'execution_lease_lost');
  end if;
  select org_id into project_org_id from public.projects where id = execution_row.project_id;
  if project_org_id is null or project_org_id <> p_org_id then
    return jsonb_build_object('error', 'organization_scope_mismatch');
  end if;
  select * into node_row from public.node_executions
    where id = p_node_execution_id and execution_id = p_execution_id
      and node_id = p_node_id and status = 'running' and worker_lease_id = p_worker_id
    for update;
  if not found then return jsonb_build_object('error', 'node_execution_not_running'); end if;

  insert into public.external_callback_waits (
    execution_id, org_id, project_id, node_id, node_execution_id, token_hash, expires_at
  ) values (
    p_execution_id, p_org_id, execution_row.project_id, p_node_id,
    p_node_execution_id, p_token_hash, p_expires_at
  );

  update public.node_executions
  set status = 'waiting', input = coalesce(p_node_input, input), output = '{}'::jsonb,
      updated_at = now()
  where id = p_node_execution_id;
  update public.executions
  set status = 'waiting', wait_kind = 'external_callback', resume_at = p_expires_at,
      resume_token = p_token_hash, worker_lease_id = null, worker_heartbeat_at = null,
      updated_at = now()
  where id = p_execution_id;

  return jsonb_build_object('wait', jsonb_build_object(
    'execution_id', p_execution_id, 'node_id', p_node_id,
    'wait_kind', 'external_callback', 'expires_at', p_expires_at
  ));
end;
$$;

-- Accept exactly one callback. The route passes callback_payload as an encrypted
-- field envelope; this RPC never interprets or exposes its contents.
create or replace function public.receive_external_callback(
  p_token_hash text,
  p_callback_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  wait_row public.external_callback_waits%rowtype;
  execution_row public.executions%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
     or p_callback_payload is null
     or pg_column_size(p_callback_payload) > 2097152 then
    return jsonb_build_object('error', 'invalid_callback_payload');
  end if;
  select * into wait_row from public.external_callback_waits
    where token_hash = p_token_hash for update;
  if not found then return jsonb_build_object('error', 'callback_not_found'); end if;
  if wait_row.status <> 'pending' then return jsonb_build_object('error', 'callback_already_used'); end if;
  if wait_row.expires_at <= now() then
    update public.external_callback_waits set status = 'expired', updated_at = now()
      where id = wait_row.id;
    return jsonb_build_object('error', 'callback_expired');
  end if;

  select * into execution_row from public.executions
    where id = wait_row.execution_id for update;
  if not found or execution_row.status <> 'waiting'
     or execution_row.wait_kind is distinct from 'external_callback'
     or execution_row.resume_token is distinct from p_token_hash
     or execution_row.current_node_id is distinct from wait_row.node_id then
    return jsonb_build_object('error', 'execution_not_waiting');
  end if;

  update public.external_callback_waits
  set status = 'received', callback_payload = p_callback_payload,
      callback_received_at = now(), updated_at = now()
  where id = wait_row.id;
  -- Keep the wait token and checkpoint until the worker claims the execution
  -- and commits the encrypted callback output under its fresh lease.
  update public.executions
  set status = 'pending', worker_lease_id = null, worker_heartbeat_at = null,
      updated_at = now()
  where id = execution_row.id;

  return jsonb_build_object('execution', jsonb_build_object(
    'id', execution_row.id, 'workflow_id', execution_row.workflow_id,
    'project_id', execution_row.project_id, 'created_by', execution_row.created_by,
    'triggered_by', execution_row.triggered_by, 'trigger_data', execution_row.trigger_data,
    'timeout_ms', execution_row.timeout_ms
  ));
end;
$$;

-- Worker-side checkpoint. p_output and p_context are encrypted by the app codec.
create or replace function public.checkpoint_external_callback(
  p_execution_id text,
  p_node_execution_id text,
  p_node_id text,
  p_worker_id uuid,
  p_token_hash text,
  p_output jsonb,
  p_context jsonb
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  execution_row public.executions%rowtype;
  wait_row public.external_callback_waits%rowtype;
  node_row public.node_executions%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  select * into execution_row from public.executions where id = p_execution_id for update;
  if not found or execution_row.status <> 'running'
     or execution_row.worker_lease_id is distinct from p_worker_id
     or execution_row.wait_kind is distinct from 'external_callback'
     or execution_row.resume_token is distinct from p_token_hash
     or execution_row.current_node_id is distinct from p_node_id then
    return false;
  end if;
  select * into wait_row from public.external_callback_waits
    where execution_id = p_execution_id and node_execution_id = p_node_execution_id
      and token_hash = p_token_hash and status = 'received'
    for update;
  if not found then return false; end if;
  select * into node_row from public.node_executions
    where id = p_node_execution_id and execution_id = p_execution_id
      and node_id = p_node_id and status = 'waiting'
    for update;
  if not found then return false; end if;

  update public.node_executions
  set status = 'success', output = coalesce(p_output, '{}'::jsonb),
      error = null, finished_at = now(),
      duration_ms = greatest(0, (extract(epoch from (now() - coalesce(started_at, now()))) * 1000)::bigint)
  where id = p_node_execution_id;
  update public.executions
  set context = coalesce(p_context, '{}'::jsonb),
      wait_kind = null, resume_at = null, resume_token = null,
      current_node_id = null, error = null, finished_at = null, updated_at = now()
  where id = p_execution_id;
  update public.external_callback_waits
  set status = 'completed', resolved_at = now(), updated_at = now()
  where id = wait_row.id;
  return true;
end;
$$;

create or replace function public.fail_external_callback_wait(
  p_token_hash text,
  p_error jsonb
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  wait_row public.external_callback_waits%rowtype;
  execution_row public.executions%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  select * into wait_row from public.external_callback_waits
    where token_hash = p_token_hash and status = 'pending' for update;
  if not found then return false; end if;
  select * into execution_row from public.executions where id = wait_row.execution_id for update;
  if not found or execution_row.status <> 'waiting'
     or execution_row.wait_kind is distinct from 'external_callback'
     or execution_row.resume_token is distinct from p_token_hash then
    return false;
  end if;
  update public.external_callback_waits set status = 'failed', resolved_at = now(), updated_at = now()
    where id = wait_row.id;
  update public.node_executions
  set status = 'error', error = coalesce(p_error, '{}'::jsonb), finished_at = now()
  where id = wait_row.node_execution_id and status = 'waiting';
  update public.executions
  set status = 'failed', error = coalesce(p_error, '{}'::jsonb), finished_at = now(),
      wait_kind = null, resume_at = null, resume_token = null, current_node_id = null,
      worker_lease_id = null, worker_heartbeat_at = null, updated_at = now()
  where id = execution_row.id;
  return true;
end;
$$;

create or replace function public.expire_external_callback_waits(p_limit integer default 25)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  wait_row public.external_callback_waits%rowtype;
  execution_row public.executions%rowtype;
  v_expired jsonb := '[]'::jsonb;
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 100));
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  for wait_row in
    select * from public.external_callback_waits
    where status = 'pending' and expires_at <= now()
    order by expires_at asc limit v_limit for update skip locked
  loop
    select * into execution_row from public.executions where id = wait_row.execution_id for update;
    update public.external_callback_waits set status = 'expired', resolved_at = now(), updated_at = now()
      where id = wait_row.id;
    if found and execution_row.id is not null and execution_row.status = 'waiting'
       and execution_row.wait_kind = 'external_callback'
       and execution_row.resume_token = wait_row.token_hash then
      update public.node_executions
      set status = 'timeout',
          error = jsonb_build_object('code', 'EXTERNAL_CALLBACK_TIMEOUT', 'message', 'External job callback did not arrive before the deadline', 'retryable', false),
          finished_at = now()
      where id = wait_row.node_execution_id and status = 'waiting';
      update public.executions
      set status = 'timeout',
          error = jsonb_build_object('code', 'EXTERNAL_CALLBACK_TIMEOUT', 'message', 'External job callback did not arrive before the deadline', 'retryable', false),
          finished_at = now(), wait_kind = null, resume_at = null, resume_token = null,
          current_node_id = null, worker_lease_id = null, worker_heartbeat_at = null,
          updated_at = now()
      where id = execution_row.id;
      v_expired := v_expired || jsonb_build_array(jsonb_build_object(
        'id', execution_row.id, 'workflow_id', execution_row.workflow_id,
        'project_id', execution_row.project_id, 'status', 'timeout'
      ));
    end if;
  end loop;
  return v_expired;
end;
$$;

revoke all on function public.pause_execution_for_external_callback(text,text,text,text,jsonb,text,uuid,text,timestamptz) from public, anon, authenticated;
revoke all on function public.receive_external_callback(text,jsonb) from public, anon, authenticated;
revoke all on function public.checkpoint_external_callback(text,text,text,uuid,text,jsonb,jsonb) from public, anon, authenticated;
revoke all on function public.fail_external_callback_wait(text,jsonb) from public, anon, authenticated;
revoke all on function public.expire_external_callback_waits(integer) from public, anon, authenticated;
grant execute on function public.pause_execution_for_external_callback(text,text,text,text,jsonb,text,uuid,text,timestamptz) to service_role;
grant execute on function public.receive_external_callback(text,jsonb) to service_role;
grant execute on function public.checkpoint_external_callback(text,text,text,uuid,text,jsonb,jsonb) to service_role;
grant execute on function public.fail_external_callback_wait(text,jsonb) to service_role;
grant execute on function public.expire_external_callback_waits(integer) to service_role;
