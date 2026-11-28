-- Durable execution worker leases and heartbeats.
-- A stale worker can be detected without allowing two live workers to claim
-- the same execution. Side-effecting nodes are never automatically re-run
-- after a crash; the worker marks the execution failed and requires explicit retry.

alter table executions add column if not exists worker_lease_id uuid;
alter table node_executions add column if not exists worker_lease_id uuid;
alter table executions add column if not exists worker_heartbeat_at timestamptz;

create index if not exists idx_executions_running_heartbeat
  on executions(status, worker_heartbeat_at)
  where status = 'running';

create or replace function public.claim_execution(
  p_execution_id text,
  p_worker_id uuid,
  p_stale_after_seconds integer default 90
)
returns executions
language plpgsql
security definer
set search_path = public
as $$
declare
  current_execution executions%rowtype;
  saved executions%rowtype;
  stale_before timestamptz := now() - make_interval(secs => greatest(p_stale_after_seconds, 10));
begin
  select * into current_execution
  from executions
  where id = p_execution_id
  for update;

  if not found then return null; end if;
  if current_execution.status in ('completed','failed','cancelled','timeout') then return null; end if;

  if current_execution.status = 'running'
     and current_execution.worker_heartbeat_at is not null
     and current_execution.worker_heartbeat_at >= stale_before then
    return null;
  end if;

  update executions
  set status = 'running',
      started_at = coalesce(started_at, now()),
      worker_lease_id = p_worker_id,
      worker_heartbeat_at = now(),
      updated_at = now()
  where id = p_execution_id
  returning * into saved;

  return saved;
end;
$$;

create or replace function public.heartbeat_execution(
  p_execution_id text,
  p_worker_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare affected integer;
begin
  update executions
  set worker_heartbeat_at = now(), updated_at = now()
  where id = p_execution_id
    and status = 'running'
    and worker_lease_id = p_worker_id;
  get diagnostics affected = row_count;
  return affected > 0;
end;
$$;

create or replace function public.release_execution_lease(
  p_execution_id text,
  p_worker_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare affected integer;
begin
  update executions
  set worker_lease_id = null, worker_heartbeat_at = null, updated_at = now()
  where id = p_execution_id
    and worker_lease_id = p_worker_id;
  get diagnostics affected = row_count;
  return affected > 0;
end;
$$;

revoke all on function public.claim_execution(text, uuid, integer) from public;
revoke all on function public.claim_execution(text, uuid, integer) from anon;
revoke all on function public.claim_execution(text, uuid, integer) from authenticated;
grant execute on function public.claim_execution(text, uuid, integer) to service_role;

revoke all on function public.heartbeat_execution(text, uuid) from public;
revoke all on function public.heartbeat_execution(text, uuid) from anon;
revoke all on function public.heartbeat_execution(text, uuid) from authenticated;
grant execute on function public.heartbeat_execution(text, uuid) to service_role;

revoke all on function public.release_execution_lease(text, uuid) from public;
revoke all on function public.release_execution_lease(text, uuid) from anon;
revoke all on function public.release_execution_lease(text, uuid) from authenticated;
grant execute on function public.release_execution_lease(text, uuid) to service_role;

create index if not exists idx_node_executions_worker_lease on node_executions(worker_lease_id) where worker_lease_id is not null;
