-- v12: close two state-integrity races that earlier hardening exposed.
-- 1) node_executions must carry the worker lease used by checkpoint fencing.
-- 2) webhook reservations must distinguish the creator from a duplicate request,
--    and stale workers must not be able to finish a reclaimed reservation.

alter table if exists public.node_executions
  add column if not exists worker_lease_id uuid;

create index if not exists idx_node_executions_worker_lease
  on public.node_executions(worker_lease_id)
  where worker_lease_id is not null;

-- The creator of a new reservation must receive reserved=true immediately.
-- A duplicate request sees the existing reservation and is told to wait/reuse it.
drop function if exists public.reserve_webhook_delivery(text,text,text);
create or replace function public.reserve_webhook_delivery(
  p_webhook_id text,
  p_idempotency_key text,
  p_execution_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  existing public.webhook_deliveries%rowtype;
  inserted integer;
begin
  p_idempotency_key := trim(p_idempotency_key);
  if length(coalesce(p_idempotency_key, '')) = 0 or length(p_idempotency_key) > 200 then
    raise exception 'invalid idempotency key';
  end if;
  if length(coalesce(p_execution_id, '')) = 0 then
    raise exception 'execution id is required';
  end if;
  if not exists (select 1 from public.webhooks where id = p_webhook_id and is_active = true) then
    raise exception 'webhook not found';
  end if;

  insert into public.webhook_deliveries(
    webhook_id, idempotency_key, execution_id, reservation_token, status, attached_at
  ) values (
    p_webhook_id, p_idempotency_key, null, p_execution_id, 'pending', null
  )
  on conflict (webhook_id, idempotency_key) do nothing;
  get diagnostics inserted = row_count;

  if inserted = 1 then
    return jsonb_build_object(
      'reserved', true,
      'execution_id', p_execution_id,
      'status', 'pending',
      'reclaimed', false
    );
  end if;

  select * into existing
  from public.webhook_deliveries
  where webhook_id = p_webhook_id and idempotency_key = p_idempotency_key
  for update;

  if not found then
    raise exception 'webhook delivery reservation failed';
  end if;

  if existing.status in ('queued', 'failed') then
    return jsonb_build_object(
      'reserved', false,
      'execution_id', existing.execution_id,
      'status', existing.status,
      'reclaimed', false
    );
  end if;

  if existing.status = 'pending' and existing.attached_at is not null and existing.execution_id is not null then
    return jsonb_build_object(
      'reserved', false,
      'execution_id', existing.execution_id,
      'status', existing.status,
      'reclaimed', false
    );
  end if;

  if existing.status = 'pending' and existing.attached_at is null
     and existing.created_at < now() - interval '2 minutes' then
    update public.webhook_deliveries
    set execution_id = null,
        reservation_token = p_execution_id,
        status = 'pending',
        attached_at = null,
        created_at = now(),
        updated_at = now()
    where webhook_id = p_webhook_id and idempotency_key = p_idempotency_key;
    return jsonb_build_object(
      'reserved', true,
      'execution_id', p_execution_id,
      'status', 'pending',
      'reclaimed', true
    );
  end if;

  return jsonb_build_object(
    'reserved', false,
    'execution_id', existing.execution_id,
    'status', existing.status,
    'reclaimed', false
  );
end;
$$;

-- A reclaimed request must not be able to mark a reservation queued/failed.
drop function if exists public.finish_webhook_delivery(text,text,text);
create or replace function public.finish_webhook_delivery(
  p_webhook_id text,
  p_idempotency_key text,
  p_reservation_token text,
  p_status text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  affected integer;
begin
  if p_status not in ('queued', 'failed') then
    raise exception 'invalid delivery status';
  end if;
  update public.webhook_deliveries
  set status = p_status,
      updated_at = now()
  where webhook_id = p_webhook_id
    and idempotency_key = trim(p_idempotency_key)
    and reservation_token = p_reservation_token
    and execution_id = p_reservation_token
    and attached_at is not null
    and status = 'pending';
  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

revoke all on function public.reserve_webhook_delivery(text,text,text) from public, anon, authenticated;
grant execute on function public.reserve_webhook_delivery(text,text,text) to service_role;
revoke all on function public.finish_webhook_delivery(text,text,text,text) from public, anon, authenticated;
grant execute on function public.finish_webhook_delivery(text,text,text,text) to service_role;

-- Make checkpoint RPCs work in the dependency-free unit-test/in-process path too,
-- while retaining strict lease fencing in the worker path.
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
  affected integer;
begin
  if p_worker_id is null then
    if not exists(select 1 from executions where id=p_execution_id and status='running') then return false; end if;
  elsif not exists(select 1 from executions where id=p_execution_id and status='running' and worker_lease_id=p_worker_id) then
    return false;
  end if;

  update node_executions
  set status='success', output=coalesce(p_output,'{}'::jsonb), finished_at=now(), duration_ms=p_duration_ms
  where id=p_node_execution_id and execution_id=p_execution_id and status='running'
    and (p_worker_id is null or worker_lease_id=p_worker_id);
  get diagnostics affected=row_count;
  if affected<>1 then return false; end if;

  update executions
  set context=coalesce(p_context,'{}'::jsonb), status='running', updated_at=now()
  where id=p_execution_id and status='running'
    and (p_worker_id is null or worker_lease_id=p_worker_id);
  get diagnostics affected=row_count;
  return affected=1;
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
  affected integer;
begin
  update node_executions
  set status='error', output=coalesce(p_output,'{}'::jsonb), error=p_node_error,
      finished_at=now(), duration_ms=p_duration_ms
  where id=p_node_execution_id and execution_id=p_execution_id and status='running'
    and (p_worker_id is null or worker_lease_id=p_worker_id);
  get diagnostics affected=row_count;
  if affected<>1 then return false; end if;

  update executions
  set status='failed', error=p_execution_error, finished_at=now(), duration_ms=p_duration_ms,
      current_node_id=(select node_id from node_executions where id=p_node_execution_id)
  where id=p_execution_id and status='running'
    and (p_worker_id is null or worker_lease_id=p_worker_id);
  get diagnostics affected=row_count;
  return affected=1;
end;
$$;

revoke all on function public.checkpoint_node_success(text,text,uuid,jsonb,jsonb,integer) from public,anon,authenticated;
grant execute on function public.checkpoint_node_success(text,text,uuid,jsonb,jsonb,integer) to service_role;
revoke all on function public.fail_node_and_execution(text,text,uuid,jsonb,jsonb,integer,jsonb) from public,anon,authenticated;
grant execute on function public.fail_node_and_execution(text,text,uuid,jsonb,jsonb,integer,jsonb) to service_role;
