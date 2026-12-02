-- 0210_event_delivery_worker_fencing.sql
--
-- 0133 documented worker fencing for event deliveries but never recorded which
-- worker claimed a row, so any worker could settle any 'delivering' delivery.
-- Record the claiming worker and require it on settle; clear it whenever the
-- row leaves 'delivering'.

alter table public.event_deliveries add column if not exists claimed_by text;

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
    set status = 'delivering', claimed_by = p_worker_id, updated_at = now()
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
      and claimed_by = p_worker_id
    for update;
  if not found then
    return 'not_claimed';
  end if;

  if p_outcome = 'delivered' then
    update event_deliveries
      set status = 'delivered',
          claimed_by = null,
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
          claimed_by = null,
          next_attempt_at = now() + interval '5 minutes',
          updated_at = now()
      where id = delivery.id;
    return 'requeued';
  end if;

  -- p_outcome = 'failed'
  if delivery.attempt + 1 >= delivery.max_attempts then
    update event_deliveries
      set status = 'dead',
          claimed_by = null,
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
          claimed_by = null,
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
      set status = 'pending', claimed_by = null, updated_at = now()
      where d.status = 'delivering'
        and d.updated_at < now() - p_older_than
      returning d.id
  loop
    return query select recovered.id::text;
  end loop;
end;
$$;

revoke all on function public.claim_event_delivery(text, text) from public, anon, authenticated;
grant execute on function public.claim_event_delivery(text, text) to service_role;
revoke all on function public.settle_event_delivery(text, text, text, integer, text, integer) from public, anon, authenticated;
grant execute on function public.settle_event_delivery(text, text, text, integer, text, integer) to service_role;
revoke all on function public.recover_stuck_event_deliveries(interval) from public, anon, authenticated;
grant execute on function public.recover_stuck_event_deliveries(interval) to service_role;
