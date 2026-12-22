-- Internal workflow-trigger delivery ledger: idempotency, fencing, retry, dead-letter, replay.
begin;
do $$
declare
  test_event_id uuid := gen_random_uuid();
  test_delivery_id uuid := gen_random_uuid();
  actor_id uuid := gen_random_uuid();
  first_claim public.workflow_trigger_deliveries%rowtype;
  second_claim public.workflow_trigger_deliveries%rowtype;
  verdict text;
  total_attempts integer;
  event_count integer;
  final_replay_count integer;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  if not (select relrowsecurity from pg_class where oid='public.workflow_trigger_events'::regclass)
     or not (select relrowsecurity from pg_class where oid='public.workflow_trigger_deliveries'::regclass)
     or not (select relrowsecurity from pg_class where oid='public.workflow_trigger_delivery_attempts'::regclass) then
    raise exception 'workflow trigger delivery tables must have RLS enabled';
  end if;
  if has_table_privilege('authenticated', 'public.workflow_trigger_deliveries', 'select') then
    raise exception 'authenticated must not read the internal delivery ledger directly';
  end if;

  insert into public.workflow_trigger_events(id,event_type,source_event_id,org_id,payload,discovery_status)
  values(test_event_id,'whatsapp','wamid-migration-test-'||test_event_id::text,'org-trigger-test',
    '{"phoneNumberId":"phone-test","triggerData":{"messageId":"wamid-test"}}'::jsonb,'discovered');
  insert into public.workflow_trigger_events(event_type,source_event_id,org_id,payload)
  values('whatsapp','wamid-migration-test-'||test_event_id::text,'org-trigger-test','{}'::jsonb)
  on conflict(event_type,source_event_id) do nothing;
  select count(*) into event_count from public.workflow_trigger_events
    where event_type='whatsapp' and source_event_id='wamid-migration-test-'||test_event_id::text;
  if event_count <> 1 then raise exception 'duplicate source event created more than one durable event'; end if;

  insert into public.workflow_trigger_deliveries(
    id,trigger_event_id,org_id,workflow_id,project_id,workflow_version,workflow_definition,max_attempts
  ) values(test_delivery_id,test_event_id,'org-trigger-test','workflow-test-'||test_event_id::text,'project-test-'||test_event_id::text,
    1,'{"nodes":[],"edges":[]}'::jsonb,3);

  select * into first_claim from public.claim_workflow_trigger_deliveries('worker-first',20,60)
    where id=test_delivery_id;
  if first_claim.id is null then raise exception 'first worker did not atomically claim delivery'; end if;
  if exists(select 1 from public.claim_workflow_trigger_deliveries('worker-contender',20,60) where id=test_delivery_id) then
    raise exception 'concurrent/repeated claim received a live delivery lease';
  end if;

  update public.workflow_trigger_deliveries set lease_expires_at=now()-interval '1 second' where id=test_delivery_id;
  select * into second_claim from public.claim_workflow_trigger_deliveries('worker-recovery',20,60)
    where id=test_delivery_id;
  if second_claim.id is null or second_claim.lease_token=first_claim.lease_token then
    raise exception 'expired lease was not reclaimed with a fresh fencing token';
  end if;
  verdict := public.settle_workflow_trigger_delivery(test_delivery_id,first_claim.lease_token,'delivered','exec-stale',null);
  if verdict <> 'stale_worker' then raise exception 'expired worker was allowed to settle delivery'; end if;
  verdict := public.settle_workflow_trigger_delivery(test_delivery_id,second_claim.lease_token,'failed',null,
    '{"code":"INJECTED_PROVIDER_FAILURE","message":"injected","retryable":true}'::jsonb);
  if verdict <> 'retrying' then raise exception 'first failed attempt should enter bounded retry'; end if;

  update public.workflow_trigger_deliveries set next_attempt_at=now()-interval '1 second' where id=test_delivery_id;
  select * into first_claim from public.claim_workflow_trigger_deliveries('worker-third',20,60)
    where id=test_delivery_id;
  if first_claim.id is null or first_claim.attempt_count <> 3 then raise exception 'scheduled retry was not claimable'; end if;
  verdict := public.settle_workflow_trigger_delivery(test_delivery_id,first_claim.lease_token,'failed',null,
    '{"code":"INJECTED_RETRY_EXHAUSTION","message":"retry exhausted","retryable":false}'::jsonb);
  if verdict <> 'dead' then raise exception 'exhausted delivery did not enter dead-letter state'; end if;
  if not exists(select 1 from public.workflow_trigger_deliveries where id=test_delivery_id and status='dead'
    and last_failure->>'code'='INJECTED_RETRY_EXHAUSTION') then raise exception 'dead-letter failure details were not persisted'; end if;

  verdict := public.replay_workflow_trigger_delivery(test_delivery_id,actor_id);
  if verdict <> 'queued' then raise exception 'dead-letter replay was rejected'; end if;
  select * into second_claim from public.claim_workflow_trigger_deliveries('worker-replay',20,60)
    where id=test_delivery_id;
  if second_claim.id is null or second_claim.replay_count <> 1 or second_claim.attempt_count <> 1 then
    raise exception 'replay did not start a new, auditable delivery cycle';
  end if;
  verdict := public.settle_workflow_trigger_delivery(test_delivery_id,second_claim.lease_token,'delivered','exec-once',null);
  if verdict <> 'delivered' then raise exception 'replayed delivery did not settle'; end if;
  select count(*) into total_attempts from public.workflow_trigger_delivery_attempts a where a.delivery_id=test_delivery_id;
  select d.replay_count into final_replay_count from public.workflow_trigger_deliveries d where d.id=test_delivery_id;
  if total_attempts <> 4 or final_replay_count <> 1 then raise exception 'attempt history or replay count was not retained'; end if;
  if not exists(select 1 from public.workflow_trigger_delivery_attempts
    where workflow_trigger_delivery_attempts.delivery_id=test_delivery_id and delivery_cycle=1 and attempt_number=1 and status='delivered') then
    raise exception 'replay must persist a distinct attempt cycle';
  end if;
end $$;
rollback;

