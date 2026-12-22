-- Internal durable workflow-trigger delivery ledger. Webhook subscriptions use
-- event_deliveries; these records own native WhatsApp and execution.error fan-out.
create table if not exists public.workflow_trigger_events (
  id uuid primary key default gen_random_uuid(),
  event_type text not null check (event_type in ('whatsapp', 'execution.error')),
  source_event_id text not null check (length(source_event_id) between 1 and 200),
  org_id text not null,
  payload jsonb not null,
  discovery_status text not null default 'pending' check (discovery_status in ('pending','discovering','discovered')),
  discovery_cursor text,
  discovery_attempt_count integer not null default 0 check (discovery_attempt_count >= 0),
  discovery_next_attempt_at timestamptz not null default now(),
  discovery_lease_token uuid,
  discovery_lease_expires_at timestamptz,
  discovery_failure jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_type, source_event_id)
);
create table if not exists public.workflow_trigger_deliveries (
  id uuid primary key default gen_random_uuid(),
  trigger_event_id uuid not null references public.workflow_trigger_events(id) on delete cascade,
  org_id text not null,
  workflow_id text not null,
  project_id text not null,
  workflow_version integer not null default 1 check (workflow_version > 0),
  workflow_definition jsonb not null,
  status text not null default 'pending' check (status in ('pending','delivering','retrying','delivered','dead')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 8 check (max_attempts between 1 and 20),
  replay_count integer not null default 0 check (replay_count >= 0),
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  execution_id text,
  last_failure jsonb,
  replayed_by uuid,
  replayed_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (trigger_event_id, workflow_id)
);
create table if not exists public.workflow_trigger_delivery_attempts (
  id bigint generated always as identity primary key,
  delivery_id uuid not null references public.workflow_trigger_deliveries(id) on delete cascade,
  delivery_cycle integer not null default 0 check (delivery_cycle >= 0),
  attempt_number integer not null check (attempt_number > 0),
  worker_id text not null,
  lease_token uuid not null,
  status text not null default 'running' check (status in ('running','delivered','retrying','dead','lease_expired')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  execution_id text,
  failure jsonb,
  unique (delivery_id, delivery_cycle, attempt_number)
);
create index if not exists workflow_trigger_events_discovery_idx
  on public.workflow_trigger_events(discovery_next_attempt_at, created_at) where discovery_status <> 'discovered';
create index if not exists workflow_trigger_deliveries_due_idx
  on public.workflow_trigger_deliveries(next_attempt_at, created_at) where status in ('pending','retrying');
create index if not exists workflow_trigger_deliveries_lease_idx
  on public.workflow_trigger_deliveries(lease_expires_at) where status = 'delivering';
create index if not exists workflow_trigger_deliveries_org_status_idx
  on public.workflow_trigger_deliveries(org_id, status, created_at desc);
create index if not exists workflow_trigger_delivery_attempts_delivery_idx
  on public.workflow_trigger_delivery_attempts(delivery_id, attempt_number desc);
alter table public.workflow_trigger_events enable row level security;
alter table public.workflow_trigger_deliveries enable row level security;
alter table public.workflow_trigger_delivery_attempts enable row level security;
revoke all on public.workflow_trigger_events, public.workflow_trigger_deliveries, public.workflow_trigger_delivery_attempts from public, anon, authenticated;
grant select, insert, update, delete on public.workflow_trigger_events, public.workflow_trigger_deliveries, public.workflow_trigger_delivery_attempts to service_role;
grant usage, select on sequence public.workflow_trigger_delivery_attempts_id_seq to service_role;

create or replace function public.claim_workflow_trigger_events(p_limit integer default 10)
returns setof public.workflow_trigger_events language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(auth.jwt()->>'role', '') <> 'service_role' then raise exception 'service_role required'; end if;
  return query
  with candidates as (
    select e.id from public.workflow_trigger_events e
    where e.discovery_status <> 'discovered' and e.discovery_next_attempt_at <= now()
      and (e.discovery_lease_expires_at is null or e.discovery_lease_expires_at <= now())
    order by e.discovery_next_attempt_at, e.created_at, e.id
    for update skip locked limit greatest(1, least(coalesce(p_limit, 10), 100))
  )
  update public.workflow_trigger_events e
  set discovery_status = 'discovering', discovery_attempt_count = e.discovery_attempt_count + 1,
      discovery_lease_token = gen_random_uuid(), discovery_lease_expires_at = now() + interval '5 minutes',
      discovery_failure = null, updated_at = now()
  from candidates c where e.id = c.id returning e.*;
end;
$$;

create or replace function public.record_workflow_trigger_discovery_page(
  p_event_id uuid, p_lease_token uuid, p_after_workflow_id text, p_deliveries jsonb, p_done boolean default false
) returns integer language plpgsql security definer set search_path = '' as $$
declare event_row public.workflow_trigger_events%rowtype; inserted_count integer;
begin
  if coalesce(auth.jwt()->>'role', '') <> 'service_role' then raise exception 'service_role required'; end if;
  if jsonb_typeof(coalesce(p_deliveries, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_deliveries, '[]'::jsonb)) > 500 then
    raise exception 'discovery page must be an array of at most 500 deliveries';
  end if;
  select * into event_row from public.workflow_trigger_events
    where id = p_event_id and discovery_status = 'discovering'
      and discovery_lease_token = p_lease_token and discovery_lease_expires_at > now() for update;
  if not found then return -1; end if;
  insert into public.workflow_trigger_deliveries(trigger_event_id, org_id, workflow_id, project_id, workflow_version, workflow_definition)
  select p_event_id, event_row.org_id, item->>'workflow_id', item->>'project_id',
    greatest(1, coalesce((item->>'workflow_version')::integer, 1)), item->'workflow_definition'
  from jsonb_array_elements(coalesce(p_deliveries, '[]'::jsonb)) item
  where nullif(item->>'workflow_id', '') is not null and nullif(item->>'project_id', '') is not null
    and jsonb_typeof(item->'workflow_definition') = 'object'
  on conflict (trigger_event_id, workflow_id) do nothing;
  get diagnostics inserted_count = row_count;
  update public.workflow_trigger_events
  set discovery_cursor = p_after_workflow_id,
      discovery_status = case when p_done then 'discovered' else 'discovering' end,
      discovery_lease_token = case when p_done then null else p_lease_token end,
      discovery_lease_expires_at = case when p_done then null else now() + interval '5 minutes' end,
      updated_at = now()
  where id = p_event_id and discovery_lease_token = p_lease_token;
  return inserted_count;
end;
$$;

create or replace function public.fail_workflow_trigger_discovery(p_event_id uuid, p_lease_token uuid, p_failure jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare changed integer;
begin
  if coalesce(auth.jwt()->>'role', '') <> 'service_role' then raise exception 'service_role required'; end if;
  update public.workflow_trigger_events
  set discovery_status = 'pending', discovery_lease_token = null, discovery_lease_expires_at = null,
      discovery_next_attempt_at = now() + make_interval(secs => least(3600, 5 * power(2, least(discovery_attempt_count, 9))) * (0.9 + random() * 0.2)),
      discovery_failure = jsonb_build_object(
        'code', coalesce(p_failure->>'code', 'DISCOVERY_FAILED'),
        'message', left(coalesce(p_failure->>'message', 'Workflow discovery failed'), 500),
        'retryable', true
      ), updated_at = now()
  where id = p_event_id and discovery_lease_token = p_lease_token and discovery_status = 'discovering';
  get diagnostics changed = row_count; return changed = 1;
end;
$$;

create or replace function public.claim_workflow_trigger_deliveries(p_worker_id text, p_limit integer default 20, p_lease_seconds integer default 60)
returns setof public.workflow_trigger_deliveries language plpgsql security definer set search_path = '' as $$
declare row_item public.workflow_trigger_deliveries%rowtype;
begin
  if coalesce(auth.jwt()->>'role', '') <> 'service_role' then raise exception 'service_role required'; end if;
  if nullif(btrim(p_worker_id), '') is null then raise exception 'worker id is required'; end if;
  update public.workflow_trigger_delivery_attempts a
  set status = 'lease_expired', finished_at = now(),
      failure = jsonb_build_object('code','WORKER_LEASE_EXPIRED','message','Worker lease expired before settlement','retryable',true)
  from public.workflow_trigger_deliveries d
  where a.delivery_id = d.id and a.delivery_cycle = d.replay_count and a.attempt_number = d.attempt_count and a.status = 'running'
    and d.status = 'delivering' and d.lease_expires_at <= now();
  update public.workflow_trigger_deliveries d
  set status = 'dead', lease_token = null, lease_expires_at = null,
      last_failure = jsonb_build_object('code','RETRY_EXHAUSTED','message','Delivery exhausted after worker lease expiry','retryable',false),
      updated_at = now()
  where d.status = 'delivering' and d.lease_expires_at <= now() and d.attempt_count >= d.max_attempts;
  for row_item in
    with candidates as (
      select d.id from public.workflow_trigger_deliveries d
      join public.workflow_trigger_events e on e.id = d.trigger_event_id
      where e.discovery_status = 'discovered' and d.attempt_count < d.max_attempts
        and ((d.status in ('pending','retrying') and d.next_attempt_at <= now())
          or (d.status = 'delivering' and d.lease_expires_at <= now()))
      order by d.next_attempt_at, d.created_at, d.id
      for update of d skip locked limit greatest(1, least(coalesce(p_limit, 20), 200))
    )
    update public.workflow_trigger_deliveries d
    set status = 'delivering', attempt_count = d.attempt_count + 1, lease_token = gen_random_uuid(),
        lease_expires_at = now() + make_interval(secs => greatest(10, least(coalesce(p_lease_seconds, 60), 600))),
        updated_at = now()
    from candidates c where d.id = c.id returning d.*
  loop
    insert into public.workflow_trigger_delivery_attempts(delivery_id, delivery_cycle, attempt_number, worker_id, lease_token)
    values (row_item.id, row_item.replay_count, row_item.attempt_count, p_worker_id, row_item.lease_token);
    return next row_item;
  end loop;
end;
$$;

create or replace function public.settle_workflow_trigger_delivery(
  p_delivery_id uuid, p_lease_token uuid, p_outcome text, p_execution_id text default null, p_failure jsonb default null
) returns text language plpgsql security definer set search_path = '' as $$
declare delivery public.workflow_trigger_deliveries%rowtype; next_status text; delay_seconds double precision;
begin
  if coalesce(auth.jwt()->>'role', '') <> 'service_role' then raise exception 'service_role required'; end if;
  if p_outcome not in ('delivered','failed') then raise exception 'invalid delivery outcome'; end if;
  select * into delivery from public.workflow_trigger_deliveries
  where id = p_delivery_id and status = 'delivering' and lease_token = p_lease_token and lease_expires_at > now() for update;
  if not found then return 'stale_worker'; end if;
  if p_outcome = 'delivered' then
    update public.workflow_trigger_deliveries set status = 'delivered', execution_id = p_execution_id,
      delivered_at = now(), lease_token = null, lease_expires_at = null, last_failure = null, updated_at = now() where id = delivery.id;
    update public.workflow_trigger_delivery_attempts set status = 'delivered', finished_at = now(), execution_id = p_execution_id
      where delivery_id = delivery.id and delivery_cycle = delivery.replay_count and attempt_number = delivery.attempt_count and lease_token = p_lease_token and status = 'running';
    return 'delivered';
  end if;
  next_status := case when delivery.attempt_count >= delivery.max_attempts then 'dead' else 'retrying' end;
  delay_seconds := least(3600, 5 * power(2, greatest(0, delivery.attempt_count - 1))) * (0.8 + random() * 0.4);
  update public.workflow_trigger_deliveries set status = next_status,
    next_attempt_at = case when next_status = 'retrying' then now() + make_interval(secs => delay_seconds) else next_attempt_at end,
    lease_token = null, lease_expires_at = null,
    last_failure = jsonb_build_object(
      'code', coalesce(p_failure->>'code', 'DELIVERY_FAILED'),
      'message', left(coalesce(p_failure->>'message', 'Delivery failed'), 500),
      'retryable', coalesce((p_failure->>'retryable')::boolean, true),
      'name', left(coalesce(p_failure->>'name', ''), 80)
    ),
    updated_at = now() where id = delivery.id;
  update public.workflow_trigger_delivery_attempts set status = next_status, finished_at = now(), failure = p_failure
    where delivery_id = delivery.id and delivery_cycle = delivery.replay_count and attempt_number = delivery.attempt_count and lease_token = p_lease_token and status = 'running';
  return next_status;
end;
$$;

create or replace function public.replay_workflow_trigger_delivery(p_delivery_id uuid, p_actor_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare changed integer;
begin
  if coalesce(auth.jwt()->>'role', '') <> 'service_role' then raise exception 'service_role required'; end if;
  if p_actor_id is null then raise exception 'actor id is required'; end if;
  update public.workflow_trigger_deliveries set status = 'pending', attempt_count = 0, next_attempt_at = now(),
    last_failure = null, replay_count = replay_count + 1, replayed_by = p_actor_id, replayed_at = now(), updated_at = now()
  where id = p_delivery_id and status = 'dead' and lease_token is null;
  get diagnostics changed = row_count;
  if changed = 0 then return 'not_replayable'; end if;
  return 'queued';
end;
$$;

revoke all on function public.claim_workflow_trigger_events(integer) from public, anon, authenticated;
revoke all on function public.record_workflow_trigger_discovery_page(uuid, uuid, text, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.fail_workflow_trigger_discovery(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.claim_workflow_trigger_deliveries(text, integer, integer) from public, anon, authenticated;
revoke all on function public.settle_workflow_trigger_delivery(uuid, uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.replay_workflow_trigger_delivery(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_workflow_trigger_events(integer) to service_role;
grant execute on function public.record_workflow_trigger_discovery_page(uuid, uuid, text, jsonb, boolean) to service_role;
grant execute on function public.fail_workflow_trigger_discovery(uuid, uuid, jsonb) to service_role;
grant execute on function public.claim_workflow_trigger_deliveries(text, integer, integer) to service_role;
grant execute on function public.settle_workflow_trigger_delivery(uuid, uuid, text, text, jsonb) to service_role;
grant execute on function public.replay_workflow_trigger_delivery(uuid, uuid) to service_role;

