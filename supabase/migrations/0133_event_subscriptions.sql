-- 0133_event_subscriptions.sql
--
-- Native webhook subscriptions: org endpoints that receive FlowPilot platform
-- events (execution.completed, execution.failed, workflow.published,
-- credential.rotated) as signed HTTP deliveries.
--
-- Design notes:
--  * event_subscriptions is org-scoped with an owning project (ownership and
--    plan limits follow the webhooks table's project model).
--  * The endpoint signing secret is stored ONLY in encrypted form
--    (credential-vault envelope). It is never selected through the
--    authorization gate.
--  * event_deliveries is the durable delivery ledger. (subscription_id,
--    event_id) is unique, so emitters and the reconciliation sweep can both
--    insert with ON CONFLICT DO NOTHING: at-least-once emission collapses to
--    exactly one delivery row per event per subscription.
--  * Delivery attempts are claimed and settled through SECURITY DEFINER RPCs
--    with worker fencing, mirroring the execution lease pattern.
--  * Backoff is exponential (30s base, 1h cap, <=20% jitter) computed in the
--    settle RPC so every producer agrees on the schedule.
--  * Sustained failure auto-pauses a subscription (status 'paused') when
--    consecutive failed deliveries cross a threshold; a successful delivery
--    resets the counter. Resuming is an explicit user action.
--  * RLS is enabled on both tables and every table privilege is revoked from
--    public/anon/authenticated (0127 posture): only the service role reaches
--    these rows, through org-scoped API queries.

create table if not exists event_subscriptions (
  id text primary key default ('es-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references organizations(id) on delete cascade,
  project_id text not null references projects(id) on delete cascade,
  name text not null check (length(name) between 1 and 120),
  endpoint_url text not null check (endpoint_url ~ '^https://\S{1,2044}$'),
  event_types text[] not null check (cardinality(event_types) between 1 and 50),
  secret_encrypted text not null check (length(secret_encrypted) between 1 and 20000),
  secret_version integer not null default 1 check (secret_version between 1 and 1000000),
  status text not null default 'active' check (status in ('active', 'paused', 'disabled')),
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  paused_at timestamptz,
  paused_reason text,
  last_delivery_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_event_subscriptions_org_status
  on event_subscriptions (org_id, status);
create index if not exists idx_event_subscriptions_project
  on event_subscriptions (project_id);

create table if not exists event_deliveries (
  id text primary key default ('ed-' || replace(gen_random_uuid()::text, '-', '')),
  subscription_id text not null references event_subscriptions(id) on delete cascade,
  org_id text not null references organizations(id) on delete cascade,
  event_type text not null check (length(event_type) between 1 and 120),
  event_id text not null check (length(event_id) between 1 and 200),
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'delivering', 'delivered', 'failed', 'dead')),
  attempt integer not null default 0 check (attempt >= 0),
  max_attempts integer not null default 12 check (max_attempts between 1 and 50),
  next_attempt_at timestamptz not null default now(),
  last_response_status integer,
  last_error text,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (subscription_id, event_id)
);

create index if not exists idx_event_deliveries_due
  on event_deliveries (status, next_attempt_at)
  where status in ('pending', 'failed');
create index if not exists idx_event_deliveries_sub_created
  on event_deliveries (subscription_id, created_at desc);
create index if not exists idx_event_deliveries_stuck
  on event_deliveries (updated_at)
  where status = 'delivering';

drop trigger if exists event_subscriptions_set_updated_at on event_subscriptions;
create trigger event_subscriptions_set_updated_at before update on event_subscriptions
  for each row execute function public.set_updated_at();

drop trigger if exists event_deliveries_set_updated_at on event_deliveries;
create trigger event_deliveries_set_updated_at before update on event_deliveries
  for each row execute function public.set_updated_at();

revoke all on event_subscriptions from public, anon, authenticated;
revoke all on event_deliveries from public, anon, authenticated;

alter table event_subscriptions enable row level security;
alter table event_deliveries enable row level security;

-- ── Claim ────────────────────────────────────────────────────────────────────
-- Atomically move one due delivery to 'delivering' for a specific worker.
-- Returns the delivery only when it was still claimable; a lost race or a
-- fenced worker sees NULL.

create or replace function public.claim_event_delivery(
  p_delivery_id text,
  p_worker_id text
)
returns table (
  id text,
  subscription_id text,
  org_id text,
  event_type text,
  event_id text,
  payload jsonb,
  attempt integer,
  max_attempts integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed public.event_deliveries%rowtype;
begin
  -- Same guard as claim_due_event_triggers (0113): these RPCs mutate
  -- delivery state and must only be reachable by the delivery worker.
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  if p_worker_id is null or length(trim(p_worker_id)) = 0 then
    raise exception 'worker id is required';
  end if;
  -- The table is aliased (d.) because RETURNS TABLE columns become plpgsql
  -- variables; a bare `where id = ...` would be ambiguous.
  update public.event_deliveries d
    set status = 'delivering', updated_at = now()
    where d.id = p_delivery_id
      and d.status in ('pending', 'failed')
      and d.next_attempt_at <= now()
    returning d.* into claimed;
  if not found then
    return;
  end if;
  return query select
    claimed.id, claimed.subscription_id, claimed.org_id, claimed.event_type,
    claimed.event_id, claimed.payload, claimed.attempt, claimed.max_attempts;
end;
$$;

-- ── Settle ───────────────────────────────────────────────────────────────────
-- p_outcome:
--   'delivered' — 2xx (or 410 "gone", which the worker maps to delivered):
--     mark delivered, reset the subscription's failure counter.
--   'failed'    — non-2xx or transport error: increment attempt; dead-letter
--     at max_attempts, otherwise schedule the exponential retry.
--   'paused'    — subscription is paused/disabled: return the delivery to
--     'pending' with a short delay, without counting a failure.
-- Worker fencing: only the worker that claimed the row may settle it.

create or replace function public.settle_event_delivery(
  p_delivery_id text,
  p_worker_id text,
  p_outcome text,
  p_response_status integer,
  p_error text,
  p_pause_threshold integer default 25
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  delivery public.event_deliveries%rowtype;
  backoff_seconds double precision;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  if p_worker_id is null or length(trim(p_worker_id)) = 0 then
    raise exception 'worker id is required';
  end if;
  if p_outcome not in ('delivered', 'failed', 'paused') then
    raise exception 'invalid delivery outcome';
  end if;
  if p_pause_threshold is null or p_pause_threshold < 3 then
    p_pause_threshold := 25;
  end if;

  select * into delivery
    from public.event_deliveries
    where id = p_delivery_id and status = 'delivering'
    for update;
  if not found then
    return 'not_claimed';
  end if;

  if p_outcome = 'delivered' then
    update event_deliveries
      set status = 'delivered',
          delivered_at = now(),
          last_response_status = p_response_status,
          last_error = null,
          updated_at = now()
      where id = delivery.id;
    update event_subscriptions
      set consecutive_failures = 0,
          last_delivery_at = now()
      where id = delivery.subscription_id;
    return 'delivered';
  end if;

  if p_outcome = 'paused' then
    update event_deliveries
      set status = 'pending',
          next_attempt_at = now() + interval '5 minutes',
          updated_at = now()
      where id = delivery.id;
    return 'requeued';
  end if;

  -- p_outcome = 'failed'
  if delivery.attempt + 1 >= delivery.max_attempts then
    update event_deliveries
      set status = 'dead',
          attempt = delivery.attempt + 1,
          last_response_status = p_response_status,
          last_error = left(coalesce(p_error, 'Delivery failed'), 500),
          updated_at = now()
      where id = delivery.id;
    update event_subscriptions
      set consecutive_failures = consecutive_failures + 1,
          paused_at = case
            when consecutive_failures + 1 >= p_pause_threshold then now()
            else paused_at end,
          paused_reason = case
            when consecutive_failures + 1 >= p_pause_threshold
              then 'auto_paused_sustained_failures'
            else paused_reason end,
          status = case
            when consecutive_failures + 1 >= p_pause_threshold
              and status = 'active' then 'paused'
            else status end
      where id = delivery.subscription_id;
    return 'dead';
  end if;

  -- Exponential backoff: 30s base, doubled per attempt, capped at 1 hour,
  -- with up to 20% multiplicative jitter so bursts do not synchronize.
  backoff_seconds := least(30 * pow(2, delivery.attempt + 1), 3600);
  backoff_seconds := backoff_seconds * (0.9 + random() * 0.2);

  update event_deliveries
    set status = 'failed',
        attempt = delivery.attempt + 1,
        next_attempt_at = now() + make_interval(secs => backoff_seconds),
        last_response_status = p_response_status,
        last_error = left(coalesce(p_error, 'Delivery failed'), 500),
        updated_at = now()
    where id = delivery.id;
  update event_subscriptions
    set consecutive_failures = consecutive_failures + 1
    where id = delivery.subscription_id;
  return 'retry_scheduled';
end;
$$;

-- ── Stuck-delivery recovery ─────────────────────────────────────────────────
-- A worker that crashes mid-delivery leaves the row 'delivering' forever.
-- The reconciliation sweep requeues rows stuck past the threshold and
-- returns their ids for re-enqueueing.

create or replace function public.recover_stuck_event_deliveries(
  p_older_than interval default interval '10 minutes'
)
returns table (id text)
language plpgsql
security definer
set search_path = public
as $$
declare
  recovered record;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  -- Aliased (d.) because RETURNS TABLE(id) makes `id` a plpgsql variable;
  -- the returning clause must reference the column explicitly.
  for recovered in
    update public.event_deliveries d
      set status = 'pending', updated_at = now()
      where d.status = 'delivering'
        and d.updated_at < now() - p_older_than
      returning d.id
  loop
    return query select recovered.id::text;
  end loop;
end;
$$;

-- ── History GC ───────────────────────────────────────────────────────────────

create or replace function public.cleanup_event_deliveries(
  p_older_than interval default interval '30 days'
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  deleted_count integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  delete from public.event_deliveries where created_at < now() - p_older_than;
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

revoke all on function public.claim_event_delivery(text, text) from public, anon, authenticated;
grant execute on function public.claim_event_delivery(text, text) to service_role;
revoke all on function public.settle_event_delivery(text, text, text, integer, text, integer) from public, anon, authenticated;
grant execute on function public.settle_event_delivery(text, text, text, integer, text, integer) to service_role;
revoke all on function public.recover_stuck_event_deliveries(interval) from public, anon, authenticated;
grant execute on function public.recover_stuck_event_deliveries(interval) to service_role;
revoke all on function public.cleanup_event_deliveries(interval) from public, anon, authenticated;
grant execute on function public.cleanup_event_deliveries(interval) to service_role;
