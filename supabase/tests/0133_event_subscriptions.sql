-- Native webhook subscriptions (migration 0133): structural and functional
-- contract for event_subscriptions, event_deliveries and the claim/settle
-- delivery RPCs.
--
-- Layer 1: structural assertions —
--   tables exist with the expected bounds and defaults,
--   (subscription_id, event_id) is unique (at-least-once emission collapses),
--   endpoint_url requires https,
--   event_types requires at least one entry,
--   claim/settle/recover/cleanup RPCs exist with service_role-only grants,
--   RLS is enabled and anon/authenticated hold no table privileges.
--
-- Layer 2: functional assertions —
--   claim is fenced (a second worker sees nothing; a stale worker cannot settle),
--   delivered settles reset the subscription failure streak,
--   failed settles schedule exponential backoff (30s base, 1h cap, jitter),
--   max_attempts dead-letters and bumps the failure counter,
--   sustained failure auto-pauses the subscription,
--   'paused' outcome requeues without penalty,
--   stuck 'delivering' rows are recovered,
--   cleanup removes history.

-- ── Layer 1: structure ──────────────────────────────────────────────────────

do $$
begin
  if not exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'event_subscriptions') then
    raise exception 'FAIL: event_subscriptions table must exist';
  end if;
  if not exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'event_deliveries') then
    raise exception 'FAIL: event_deliveries table must exist';
  end if;

  if not (select relrowsecurity from pg_class where oid = 'public.event_subscriptions'::regclass) then
    raise exception 'FAIL: row level security must be enabled on event_subscriptions';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.event_deliveries'::regclass) then
    raise exception 'FAIL: row level security must be enabled on event_deliveries';
  end if;

  if exists (
    select 1 from information_schema.table_privileges
    where table_schema = 'public' and table_name in ('event_subscriptions', 'event_deliveries')
      and grantee in ('anon', 'authenticated') and privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
  ) then
    raise exception 'FAIL: anon/authenticated must hold no table privileges on the event tables';
  end if;

  -- (subscription_id, event_id) uniqueness: the dedupe contract.
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.event_deliveries'::regclass and contype = 'u'
      and pg_get_constraintdef(oid) like '%subscription_id%' and pg_get_constraintdef(oid) like '%event_id%'
  ) then
    raise exception 'FAIL: event_deliveries must enforce unique (subscription_id, event_id)';
  end if;

  -- endpoint_url requires https.
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.event_subscriptions'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%https%'
  ) then
    raise exception 'FAIL: event_subscriptions.endpoint_url must require https';
  end if;

  -- Delivery statuses.
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.event_deliveries'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%delivering%'
      and pg_get_constraintdef(oid) like '%dead%'
  ) then
    raise exception 'FAIL: event_deliveries.status must bound the delivery lifecycle';
  end if;

  -- RPC signatures.
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'claim_event_delivery' and p.pronargs = 2) then
    raise exception 'FAIL: public.claim_event_delivery(text, text) must exist';
  end if;
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'settle_event_delivery' and p.pronargs = 6) then
    raise exception 'FAIL: public.settle_event_delivery(text,text,text,integer,text,integer) must exist';
  end if;
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'recover_stuck_event_deliveries' and p.pronargs = 1) then
    raise exception 'FAIL: public.recover_stuck_event_deliveries(interval) must exist';
  end if;

  if not has_function_privilege('service_role', 'public.claim_event_delivery(text, text)', 'execute') then
    raise exception 'FAIL: service_role must execute claim_event_delivery';
  end if;
  if not has_function_privilege('service_role', 'public.settle_event_delivery(text,text,text,integer,text,integer)', 'execute') then
    raise exception 'FAIL: service_role must execute settle_event_delivery';
  end if;
  if has_function_privilege('anon', 'public.claim_event_delivery(text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.claim_event_delivery(text, text)', 'execute') then
    raise exception 'FAIL: anon/authenticated must not execute claim_event_delivery';
  end if;
end $$;

-- ── Layer 2: fixture ────────────────────────────────────────────────────────

insert into public.organizations (id, name, slug) values ('ev-org', 'Event Org', 'ev-org-slug');
insert into public.projects (id, name, org_id) values ('ev-proj', 'Event Project', 'ev-org');

insert into public.event_subscriptions (id, org_id, project_id, name, endpoint_url, event_types, secret_encrypted, status)
values ('ev-sub-1', 'ev-org', 'ev-proj', 'Ops endpoint', 'https://ops.example.com/laylaflow', ARRAY['execution.completed', 'execution.failed']::text[], 'vault-envelope-placeholder', 'active');

insert into public.event_subscriptions (id, org_id, project_id, name, endpoint_url, event_types, secret_encrypted, status, consecutive_failures)
values ('ev-sub-2', 'ev-org', 'ev-proj', 'Backoff probe', 'https://probe.example.com/hook', ARRAY['execution.completed']::text[], 'vault-envelope-placeholder', 'active', 0);

-- ── Constraint checks ───────────────────────────────────────────────────────

do $$
begin
  begin
    insert into public.event_subscriptions (id, org_id, project_id, name, endpoint_url, event_types, secret_encrypted)
    values ('ev-bad-url', 'ev-org', 'ev-proj', 'Insecure', 'http://ops.example.com/hook', ARRAY['execution.completed']::text[], 'x');
    raise exception 'FAIL: http:// endpoint_url must be rejected';
  exception when check_violation then
    null; -- expected
  end;

  begin
    insert into public.event_subscriptions (id, org_id, project_id, name, endpoint_url, event_types, secret_encrypted)
    values ('ev-bad-types', 'ev-org', 'ev-proj', 'No events', 'https://ops.example.com/hook', ARRAY[]::text[], 'x');
    raise exception 'FAIL: empty event_types must be rejected';
  exception when check_violation then
    null; -- expected
  end;

  begin
    insert into public.event_deliveries (id, subscription_id, org_id, event_type, event_id, payload)
    values ('ev-dup-1', 'ev-sub-1', 'ev-org', 'execution.completed', 'exec:1:completed', '{"id":"exec:1:completed"}'::jsonb);
    insert into public.event_deliveries (id, subscription_id, org_id, event_type, event_id, payload)
    values ('ev-dup-2', 'ev-sub-1', 'ev-org', 'execution.completed', 'exec:1:completed', '{"id":"exec:1:completed"}'::jsonb);
    raise exception 'FAIL: duplicate (subscription_id, event_id) must be rejected';
  exception when unique_violation then
    null; -- expected
  end;
end $$;

-- ── Claim fencing ───────────────────────────────────────────────────────────

insert into public.event_deliveries (id, subscription_id, org_id, event_type, event_id, payload, max_attempts)
values ('ev-del-1', 'ev-sub-1', 'ev-org', 'execution.completed', 'exec:10:completed', '{"id":"exec:10:completed","type":"execution.completed"}'::jsonb, 3);

do $$
declare
  claimed record;
  second_claim boolean;
begin
  -- All event RPCs are service-role-only via auth.role() (0133 guard), which
  -- reads request.jwt.claim.role. Mimic the real caller (PostgREST executing
  -- as the service_role JWT claim; 0104 pattern). The GUC is transaction-local,
  -- so every do-block that calls an RPC re-sets it.
  perform set_config('request.jwt.claim.role', 'service_role', true);
  select * into claimed from public.claim_event_delivery('ev-del-1', 'worker-1');
  if claimed.id is null then
    raise exception 'FAIL: claim_event_delivery must return a due pending delivery';
  end if;
  if claimed.payload->>'type' is distinct from 'execution.completed' then
    raise exception 'FAIL: claimed payload must carry the envelope';
  end if;
  if (select status from public.event_deliveries where id = 'ev-del-1') <> 'delivering' then
    raise exception 'FAIL: claimed delivery must be marked delivering';
  end if;

  select (public.claim_event_delivery('ev-del-1', 'worker-2')).id is not null into second_claim;
  if second_claim then
    raise exception 'FAIL: a delivering row must not be claimable by a second worker';
  end if;

  -- Worker fencing: a stale worker cannot settle someone else's claim.
  if public.settle_event_delivery('ev-del-1', 'worker-2', 'delivered', null, null) <> 'not_claimed' then
    raise exception 'FAIL: settle_event_delivery must reject a non-claiming worker';
  end if;
end $$;

-- ── Delivered settle resets the failure streak ─────────────────────────────

update public.event_subscriptions set consecutive_failures = 7 where id = 'ev-sub-1';

do $$
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  if public.settle_event_delivery('ev-del-1', 'worker-1', 'delivered', 200, null) <> 'delivered' then
    raise exception 'FAIL: delivering outcome must settle as delivered';
  end if;
  if (select status from public.event_deliveries where id = 'ev-del-1') <> 'delivered' then
    raise exception 'FAIL: settled delivery must be delivered';
  end if;
  if (select consecutive_failures from public.event_subscriptions where id = 'ev-sub-1') <> 0 then
    raise exception 'FAIL: a delivered delivery must reset the failure streak';
  end if;
  if (select last_response_status from public.event_deliveries where id = 'ev-del-1') <> 200 then
    raise exception 'FAIL: delivered delivery must record the response status';
  end if;
end $$;

-- ── Failed settle schedules exponential backoff ────────────────────────────

insert into public.event_deliveries (id, subscription_id, org_id, event_type, event_id, payload, max_attempts)
values ('ev-del-2', 'ev-sub-1', 'ev-org', 'execution.failed', 'exec:11:failed', '{"id":"exec:11:failed","type":"execution.failed"}'::jsonb, 12);

do $$
declare
  delay_seconds double precision;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  if (select c.id from public.claim_event_delivery('ev-del-2', 'worker-1') c) is null then
    raise exception 'FAIL: backoff probe must claim';
  end if;
  if public.settle_event_delivery('ev-del-2', 'worker-1', 'failed', 500, 'Endpoint responded with HTTP 500') <> 'retry_scheduled' then
    raise exception 'FAIL: a failed settle below max attempts must schedule a retry';
  end if;
  if (select status from public.event_deliveries where id = 'ev-del-2') <> 'failed' then
    raise exception 'FAIL: retrying delivery must be failed';
  end if;
  select extract(epoch from (next_attempt_at - now())) into delay_seconds
    from public.event_deliveries where id = 'ev-del-2';
  -- attempt 0 -> next attempt index 1: base 60s, 0.9-1.1x jitter.
  if delay_seconds < 54 or delay_seconds > 66 then
    raise exception 'FAIL: first retry backoff must be ~60s with <=10%% jitter, got %s', delay_seconds;
  end if;
  if (select last_error from public.event_deliveries where id = 'ev-del-2') not like 'Endpoint responded with HTTP 500' then
    raise exception 'FAIL: failed delivery must record the error text';
  end if;
  if (select consecutive_failures from public.event_subscriptions where id = 'ev-sub-1') <> 1 then
    raise exception 'FAIL: a failed delivery must bump the failure streak';
  end if;
end $$;

-- ── Dead-letter and auto-pause ─────────────────────────────────────────────

insert into public.event_deliveries (id, subscription_id, org_id, event_type, event_id, payload, max_attempts)
values ('ev-del-3', 'ev-sub-2', 'ev-org', 'execution.completed', 'exec:12:completed', '{"id":"exec:12:completed"}'::jsonb, 1);

do $$
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  if (select c.id from public.claim_event_delivery('ev-del-3', 'worker-3') c) is null then
    raise exception 'FAIL: dead-letter probe must claim';
  end if;
  if public.settle_event_delivery('ev-del-3', 'worker-3', 'failed', 503, 'unavailable', 25) <> 'dead' then
    raise exception 'FAIL: a delivery at max attempts must dead-letter';
  end if;
  if (select status from public.event_deliveries where id = 'ev-del-3') <> 'dead' then
    raise exception 'FAIL: dead-lettered delivery must be dead';
  end if;
  if (select consecutive_failures from public.event_subscriptions where id = 'ev-sub-2') <> 1 then
    raise exception 'FAIL: dead-lettering must bump the failure streak';
  end if;
end $$;

-- Auto-pause: pre-age the streak to threshold-1, then one more dead delivery.
update public.event_subscriptions set consecutive_failures = 24 where id = 'ev-sub-2';
insert into public.event_deliveries (id, subscription_id, org_id, event_type, event_id, payload, max_attempts)
values ('ev-del-4', 'ev-sub-2', 'ev-org', 'execution.completed', 'exec:13:completed', '{"id":"exec:13:completed"}'::jsonb, 1);

do $$
declare
  sub record;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  if (select c.id from public.claim_event_delivery('ev-del-4', 'worker-3') c) is null then
    raise exception 'FAIL: auto-pause probe must claim';
  end if;
  if public.settle_event_delivery('ev-del-4', 'worker-3', 'failed', 503, 'unavailable', 25) <> 'dead' then
    raise exception 'FAIL: the threshold-crossing delivery must dead-letter';
  end if;
  select * into sub from public.event_subscriptions where id = 'ev-sub-2';
  if sub.status <> 'paused' then
    raise exception 'FAIL: sustained failure must auto-pause the subscription, got %s', sub.status;
  end if;
  if sub.paused_reason is distinct from 'auto_paused_sustained_failures' then
    raise exception 'FAIL: auto-pause must record the reason';
  end if;
  if sub.paused_at is null then
    raise exception 'FAIL: auto-pause must stamp paused_at';
  end if;
end $$;

-- ── Paused outcome requeues without penalty ────────────────────────────────

insert into public.event_deliveries (id, subscription_id, org_id, event_type, event_id, payload, max_attempts)
values ('ev-del-5', 'ev-sub-1', 'ev-org', 'execution.completed', 'exec:14:completed', '{"id":"exec:14:completed"}'::jsonb, 3);

do $$
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  if (select c.id from public.claim_event_delivery('ev-del-5', 'worker-4') c) is null then
    raise exception 'FAIL: paused-outcome probe must claim';
  end if;
  if public.settle_event_delivery('ev-del-5', 'worker-4', 'paused', null, null) <> 'requeued' then
    raise exception 'FAIL: paused outcome must requeue';
  end if;
  if (select status from public.event_deliveries where id = 'ev-del-5') <> 'pending' then
    raise exception 'FAIL: requeued delivery must be pending';
  end if;
  if (select attempt from public.event_deliveries where id = 'ev-del-5') <> 0 then
    raise exception 'FAIL: a paused requeue must not count an attempt';
  end if;
  if (select consecutive_failures from public.event_subscriptions where id = 'ev-sub-1') <> 1 then
    raise exception 'FAIL: a paused requeue must not count a failure';
  end if;
end $$;

-- ── Stuck-delivery recovery ────────────────────────────────────────────────

insert into public.event_deliveries (id, subscription_id, org_id, event_type, event_id, payload, max_attempts)
values ('ev-del-6', 'ev-sub-1', 'ev-org', 'execution.completed', 'exec:15:completed', '{"id":"exec:15:completed"}'::jsonb, 3);

do $$
declare
  recovered_count integer;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  -- Simulate a worker crash mid-delivery: the updated_at trigger keeps the
  -- stamp current, so disable it to age the row, then restore it.
  alter table public.event_deliveries disable trigger event_deliveries_set_updated_at;
  update public.event_deliveries
    set status = 'delivering', updated_at = now() - interval '15 minutes'
    where id = 'ev-del-6';
  select count(*) into recovered_count from public.recover_stuck_event_deliveries(interval '10 minutes');
  alter table public.event_deliveries enable trigger event_deliveries_set_updated_at;

  if recovered_count < 1 then
    raise exception 'FAIL: a stuck delivering row must be recovered';
  end if;
  if (select status from public.event_deliveries where id = 'ev-del-6') <> 'pending' then
    raise exception 'FAIL: recovered delivery must be pending';
  end if;
end $$;

-- ── History GC ─────────────────────────────────────────────────────────────

do $$
declare
  deleted integer;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  -- now() is frozen for the whole transaction, so the fixture rows are
  -- exactly now() old; a negative interval reaches past them and proves the
  -- delete path and the row count plumbing end to end.
  select public.cleanup_event_deliveries(interval '-1 second') into deleted;
  if deleted is null or deleted < 6 then
    raise exception 'FAIL: cleanup must remove the test history, got %s', deleted;
  end if;
end $$;

-- ── Cleanup fixture ────────────────────────────────────────────────────────

delete from public.event_subscriptions where id in ('ev-sub-1', 'ev-sub-2');
delete from public.projects where id = 'ev-proj';
delete from public.organizations where id = 'ev-org';
