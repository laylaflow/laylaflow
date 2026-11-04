-- Recover webhook idempotency reservations abandoned before execution attachment.
-- A reservation carries a unique token (the caller's preallocated execution id).
-- Attach/release operations must present the same token, preventing an obsolete
-- request from deleting or attaching a reservation that has since been reclaimed.
alter table if exists public.webhook_deliveries
  add column if not exists attached_at timestamptz;

alter table if exists public.webhook_deliveries
  add column if not exists reservation_token text;

create index if not exists idx_webhook_deliveries_pending_recovery
  on public.webhook_deliveries(status, created_at)
  where status = 'pending' and attached_at is null;

create unique index if not exists idx_webhook_deliveries_reservation_token
  on public.webhook_deliveries(reservation_token)
  where reservation_token is not null;

drop function if exists public.reserve_webhook_delivery(text, text, text);
drop function if exists public.release_webhook_delivery(text, text);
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
begin
  p_idempotency_key := trim(p_idempotency_key);
  if length(p_idempotency_key) = 0 or length(p_idempotency_key) > 200 then
    raise exception 'invalid idempotency key';
  end if;
  if length(coalesce(p_execution_id, '')) = 0 then
    raise exception 'execution id is required';
  end if;
  if not exists (select 1 from public.webhooks where id = p_webhook_id and is_active = true) then
    raise exception 'webhook not found';
  end if;

  -- The unique constraint makes this safe under concurrent first delivery.
  insert into public.webhook_deliveries(
    webhook_id, idempotency_key, execution_id, reservation_token, status, attached_at
  ) values (
    p_webhook_id, p_idempotency_key, null, p_execution_id, 'pending', null
  )
  on conflict (webhook_id, idempotency_key) do nothing;

  select * into existing
  from public.webhook_deliveries
  where webhook_id = p_webhook_id and idempotency_key = p_idempotency_key
  for update;

  if not found then
    raise exception 'webhook delivery reservation failed';
  end if;

  if existing.status in ('queued', 'failed') then
    return jsonb_build_object('reserved', false, 'execution_id', existing.execution_id, 'status', existing.status);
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
    return jsonb_build_object('reserved', true, 'execution_id', p_execution_id, 'status', 'pending', 'reclaimed', true);
  end if;

  return jsonb_build_object('reserved', false, 'execution_id', existing.execution_id, 'status', existing.status);
end;
$$;

create or replace function public.attach_webhook_delivery(
  p_webhook_id text,
  p_idempotency_key text,
  p_execution_id text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  affected integer;
begin
  update public.webhook_deliveries
  set execution_id = p_execution_id,
      status = 'pending',
      attached_at = now(),
      updated_at = now()
  where webhook_id = p_webhook_id
    and idempotency_key = trim(p_idempotency_key)
    and status = 'pending'
    and attached_at is null
    and execution_id is null
    and reservation_token = p_execution_id;
  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

create or replace function public.release_webhook_delivery(
  p_webhook_id text,
  p_idempotency_key text,
  p_execution_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.webhook_deliveries
  where webhook_id = p_webhook_id
    and idempotency_key = trim(p_idempotency_key)
    and status = 'pending'
    and attached_at is null
    and reservation_token = p_execution_id;
end;
$$;

revoke all on function public.reserve_webhook_delivery(text,text,text) from public, anon, authenticated;
grant execute on function public.reserve_webhook_delivery(text,text,text) to service_role;
revoke all on function public.attach_webhook_delivery(text,text,text) from public, anon, authenticated;
grant execute on function public.attach_webhook_delivery(text,text,text) to service_role;
revoke all on function public.release_webhook_delivery(text,text,text) from public, anon, authenticated;
grant execute on function public.release_webhook_delivery(text,text,text) to service_role;
