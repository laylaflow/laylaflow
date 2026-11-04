-- Stable webhook delivery deduplication. A sender-provided delivery/idempotency
-- key is scoped to the webhook endpoint and atomically reserves the execution id.
create table if not exists webhook_deliveries (
  webhook_id text not null references webhooks(id) on delete cascade,
  idempotency_key text not null,
  execution_id text not null references executions(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','queued','failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (webhook_id, idempotency_key),
  unique (execution_id)
);

create index if not exists idx_webhook_deliveries_created on webhook_deliveries(created_at);

drop trigger if exists webhook_deliveries_set_updated_at on webhook_deliveries;
create trigger webhook_deliveries_set_updated_at before update on webhook_deliveries for each row execute function public.set_updated_at();

revoke all on webhook_deliveries from public, anon, authenticated;

-- Atomically claim a delivery key. Returns the existing execution id when a
-- duplicate arrives, otherwise reserves a fresh execution id.
create or replace function public.reserve_webhook_delivery(
  p_webhook_id text,
  p_idempotency_key text,
  p_execution_id text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  existing_id text;
begin
  if length(trim(p_idempotency_key)) = 0 or length(p_idempotency_key) > 200 then raise exception 'invalid idempotency key'; end if;
  if not exists (select 1 from webhooks where id = p_webhook_id and is_active = true) then raise exception 'webhook not found'; end if;
  insert into webhook_deliveries(webhook_id, idempotency_key, execution_id, status)
  values (p_webhook_id, trim(p_idempotency_key), p_execution_id, 'pending')
  on conflict (webhook_id, idempotency_key) do nothing;
  select execution_id into existing_id from webhook_deliveries where webhook_id = p_webhook_id and idempotency_key = trim(p_idempotency_key);
  return existing_id;
end;
$$;

create or replace function public.finish_webhook_delivery(
  p_webhook_id text,
  p_idempotency_key text,
  p_status text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_status not in ('queued','failed') then raise exception 'invalid delivery status'; end if;
  update webhook_deliveries set status = p_status, updated_at = now()
  where webhook_id = p_webhook_id and idempotency_key = trim(p_idempotency_key);
end;
$$;

revoke all on function public.reserve_webhook_delivery(text,text,text) from public, anon, authenticated;
grant execute on function public.reserve_webhook_delivery(text,text,text) to service_role;
revoke all on function public.finish_webhook_delivery(text,text,text) from public, anon, authenticated;
grant execute on function public.finish_webhook_delivery(text,text,text) to service_role;

create or replace function public.release_webhook_delivery(
  p_webhook_id text,
  p_idempotency_key text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from webhook_deliveries
  where webhook_id = p_webhook_id and idempotency_key = trim(p_idempotency_key) and status = 'pending';
end;
$$;

revoke all on function public.release_webhook_delivery(text,text) from public, anon, authenticated;
grant execute on function public.release_webhook_delivery(text,text) to service_role;

-- Keep bounded history without letting a cleanup scan grow unbounded.
create index if not exists idx_webhook_deliveries_gc on webhook_deliveries(created_at, webhook_id);


create or replace function public.cleanup_webhook_deliveries(p_older_than interval default interval '30 days')
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  deleted_count integer;
begin
  delete from webhook_deliveries where created_at < now() - p_older_than;
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

revoke all on function public.cleanup_webhook_deliveries(interval) from public, anon, authenticated;
grant execute on function public.cleanup_webhook_deliveries(interval) to service_role;
