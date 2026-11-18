-- Phase 2 queue reliability (work package 2.4): per-organization concurrency
-- ceiling in claim_execution (migration 0110) and the durable poison-job
-- bookkeeping columns on executions.
--
-- Layer 1: structural assertions (columns, defaults, RPC signature, grants).
-- Layer 2: functional assertions of the claim-time ceiling semantics —
--   fresh claims are declined at the ceiling and left pending, stale-lease
--   recovery is never ceiling-blocked, and the three-argument call keeps
--   working through the new parameter defaults.

-- ── Layer 1: structure ──────────────────────────────────────────────────────

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'executions'
      and column_name = 'queue_republish_count' and is_nullable = 'NO'
      and column_default = '0'
  ) then
    raise exception 'FAIL: executions.queue_republish_count must exist as not null default 0';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'executions'
      and column_name = 'queue_deferred_at'
  ) then
    raise exception 'FAIL: executions.queue_deferred_at must exist';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'executions'
      and column_name = 'dead_letter_reason'
  ) then
    raise exception 'FAIL: executions.dead_letter_reason must exist';
  end if;
end $$;

do $$
declare
  v_def text;
begin
  -- The four-argument identity exists and the ceiling parameter defaults to
  -- null, so existing three-argument call sites keep their exact behavior.
  select pg_get_functiondef(p.oid) into v_def
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'claim_execution' and p.pronargs = 4;
  if v_def is null then
    raise exception 'FAIL: public.claim_execution(text, uuid, integer, integer) must exist';
  end if;
  if v_def not ilike '%p_max_org_running integer default null%' then
    raise exception 'FAIL: p_max_org_running must default to null so omitted-parameter calls are unchanged';
  end if;
  if v_def not ilike '%pg_advisory_xact_lock%' then
    raise exception 'FAIL: the ceiling count must be serialized by a per-organization advisory lock';
  end if;
  -- The ceiling applies only to fresh claims of pending rows.
  if v_def not ilike '%current_execution.status = ''pending''%' then
    raise exception 'FAIL: the ceiling check must be restricted to pending rows so stale-lease recovery stays unblocked';
  end if;
  -- The superseded three-argument identity is gone.
  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'claim_execution' and p.pronargs = 3
  ) then
    raise exception 'FAIL: the pre-0110 three-argument claim_execution must be dropped';
  end if;
  if not has_function_privilege('service_role', 'public.claim_execution(text, uuid, integer, integer)', 'execute') then
    raise exception 'FAIL: service_role must be able to execute the four-argument claim_execution';
  end if;
end $$;

-- ── Layer 2: functional ceiling semantics ───────────────────────────────────

insert into public.organizations (id, name, slug) values ('qf-org', 'Queue Fairness Org', 'qf-org-slug');
insert into public.projects (id, name, org_id) values ('qf-proj', 'Queue Fairness Project', 'qf-org');
insert into public.workflows (id, name, project_id) values ('qf-wf', 'Queue Fairness Workflow', 'qf-proj');
insert into public.executions (id, workflow_id, project_id, status, worker_lease_id, worker_heartbeat_at) values
  ('qf-r1', 'qf-wf', 'qf-proj', 'running', '11111111-1111-1111-1111-111111111111', now()),
  ('qf-r2', 'qf-wf', 'qf-proj', 'running', '22222222-2222-2222-2222-222222222222', now()),
  ('qf-p1', 'qf-wf', 'qf-proj', 'pending', null, null),
  ('qf-p2', 'qf-wf', 'qf-proj', 'pending', null, null);

-- Fresh claim below the ceiling succeeds and transitions to running.
do $$
declare
  v_claim public.executions%rowtype;
begin
  select * into v_claim from public.claim_execution('qf-p1', '33333333-3333-3333-3333-333333333333', 90, 3);
  if not found or v_claim.id is distinct from 'qf-p1' or v_claim.status is distinct from 'running' then
    raise exception 'FAIL: a fresh claim below the organization ceiling must succeed';
  end if;
end $$;

-- At the ceiling the fresh claim is declined and the row stays pending
-- (the worker's recovery loop republishes it on a later cycle).
do $$
declare
  v_claim public.executions%rowtype;
  v_status text;
begin
  select * into v_claim from public.claim_execution('qf-p2', '44444444-4444-4444-4444-444444444444', 90, 3);
  if v_claim.id is not null then
    raise exception 'FAIL: a fresh claim at the organization ceiling must be declined';
  end if;
  select status into v_status from public.executions where id = 'qf-p2';
  if v_status is distinct from 'pending' then
    raise exception 'FAIL: a ceiling-declined execution must remain pending, got %', v_status;
  end if;
end $$;

-- Stale-lease recovery is never ceiling-blocked: reclaiming a running row
-- with an expired heartbeat succeeds even at the ceiling.
do $$
declare
  v_claim public.executions%rowtype;
begin
  update public.executions
  set worker_heartbeat_at = now() - interval '10 minutes'
  where id = 'qf-p1';
  select * into v_claim from public.claim_execution('qf-p1', '55555555-5555-5555-5555-555555555555', 90, 3);
  if not found or v_claim.id is distinct from 'qf-p1' or v_claim.status is distinct from 'running' then
    raise exception 'FAIL: stale-lease recovery must not be blocked by the organization ceiling';
  end if;
end $$;

-- The pre-0110 three-argument call form still works (defaults fill the new
-- parameter) and is never ceiling-limited.
do $$
declare
  v_claim public.executions%rowtype;
begin
  select * into v_claim from public.claim_execution('qf-p2', '66666666-6666-6666-6666-666666666666', 90);
  if not found or v_claim.id is distinct from 'qf-p2' or v_claim.status is distinct from 'running' then
    raise exception 'FAIL: the legacy three-argument claim form must keep working unchanged';
  end if;
end $$;

delete from public.executions where id in ('qf-r1', 'qf-r2', 'qf-p1', 'qf-p2');
delete from public.workflows where id = 'qf-wf';
delete from public.projects where id = 'qf-proj';
delete from public.organizations where id = 'qf-org';

do $$ begin raise notice 'PASS: execution queue fairness (columns, claim_execution ceiling signature/grants, fresh-claim decline, stale-recovery unblocked, legacy call form)'; end $$;
