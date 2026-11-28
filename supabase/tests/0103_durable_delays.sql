-- Durable delays (work package 2.2, migration 0112): wait states persist with
-- resume tokens and a resume timestamp, so worker restarts do not lose
-- progress and long delays no longer hold a worker lease.
--
-- Layer 1: structural assertions (columns, partial index, RPC signatures,
--   grants, RLS untouched).
-- Layer 2: functional assertions — the pause RPC fences on lease/current node,
--   persists the wait state transactionally with a waiting checkpoint row, and
--   the sweep flips only due waits back to 'pending' with the node's recorded
--   output merged into context and wait fields cleared.

-- ── Layer 1: structure ──────────────────────────────────────────────────────

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'executions' and column_name = 'wait_kind'
  ) then
    raise exception 'FAIL: executions.wait_kind must exist';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'executions' and column_name = 'resume_at' and data_type = 'timestamp with time zone'
  ) then
    raise exception 'FAIL: executions.resume_at must exist as timestamptz';
  end if;
  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public' and tablename = 'executions'
      and indexname = 'executions_due_delay_waits_idx'
      and indexdef ilike '%where%'
  ) then
    raise exception 'FAIL: the partial index over due delay waits must exist';
  end if;
  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'pause_execution_for_wait' and p.pronargs = 8
  ) then
    raise exception 'FAIL: public.pause_execution_for_wait(text,text,text,text,jsonb,text,uuid,timestamptz) must exist';
  end if;
  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'resume_due_delay_waits' and p.pronargs = 1
  ) then
    raise exception 'FAIL: public.resume_due_delay_waits(integer) must exist';
  end if;
  if not has_function_privilege('service_role', 'public.pause_execution_for_wait(text,text,text,text,jsonb,text,uuid,timestamptz)', 'execute')
     or not has_function_privilege('service_role', 'public.resume_due_delay_waits(integer)', 'execute') then
    raise exception 'FAIL: service_role must be able to execute both wait RPCs';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.executions'::regclass) then
    raise exception 'FAIL: row level security must stay enabled on executions';
  end if;
end $$;

-- ── Layer 2: functional pause and resume semantics ──────────────────────────

insert into public.organizations (id, name, slug) values ('dw-org', 'Durable Wait Org', 'dw-org-slug');
insert into public.projects (id, name, org_id) values ('dw-proj', 'Durable Wait Project', 'dw-org');
insert into public.workflows (id, name, project_id) values ('dw-wf', 'Durable Wait Workflow', 'dw-proj');

-- A running execution with a lease: the pause persists the waiting state, the
-- waiting checkpoint row, and releases the lease.
insert into public.executions (id, workflow_id, project_id, status, current_node_id, worker_lease_id, worker_heartbeat_at, context)
values ('dw-run', 'dw-wf', 'dw-proj', 'running', 'step-delay', '11111111-1111-1111-1111-111111111111', now(),
  '{"triggerData": {"a": 1}, "__laylaflow_secret": "kept"}'::jsonb);

do $$
declare
  v_result jsonb;
begin
  -- pause_execution_for_wait is service-role-only (0112 guard via auth.role(),
  -- which reads request.jwt.claim.role). Inside these SECURITY DEFINER
  -- functions current_user is the function owner, so the test mimics the
  -- real caller: PostgREST executing as the service_role JWT claim.
  perform set_config('request.jwt.claim.role', 'service_role', true);
  select public.pause_execution_for_wait(
    'dw-run', 'dw-ne-1', 'step-delay', 'delay', '{"seconds": 300}'::jsonb,
    'dw-org', '11111111-1111-1111-1111-111111111111', now() + interval '5 minutes'
  ) into v_result;
  if v_result is null or v_result->>'wait' is null then
    raise exception 'FAIL: pausing a leased running execution at its current node must succeed';
  end if;
  if (select status from public.executions where id = 'dw-run') is distinct from 'waiting'
     or (select wait_kind from public.executions where id = 'dw-run') is distinct from 'delay'
     or (select worker_lease_id from public.executions where id = 'dw-run') is not null
     or (select resume_token from public.executions where id = 'dw-run') is null
     or (select resume_at from public.executions where id = 'dw-run') is null then
    raise exception 'FAIL: the pause must leave waiting/delay state with a resume token and no lease';
  end if;
  if not exists (
    select 1 from public.node_executions
    where id = 'dw-ne-1' and execution_id = 'dw-run' and node_id = 'step-delay' and status = 'waiting'
  ) then
    raise exception 'FAIL: the pause must persist a waiting checkpoint row for the delay node';
  end if;
end $$;

-- The pause fences on the lease and current node, and on a past resume time.
do $$
declare
  v_result jsonb;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  select public.pause_execution_for_wait(
    'dw-run', 'dw-ne-2', 'step-delay', 'delay', '{}'::jsonb,
    'dw-org', null, now() + interval '1 minute'
  ) into v_result;
  if coalesce(v_result->>'error', '') <> 'execution_lease_lost' then
    raise exception 'FAIL: pausing a waiting execution must be rejected as lease-lost, got %', v_result->>'error';
  end if;
  -- The execution above is already waiting, so use a second running, leased one for the time check.
  insert into public.executions (id, workflow_id, project_id, status, current_node_id, worker_lease_id, worker_heartbeat_at)
  values ('dw-run-past', 'dw-wf', 'dw-proj', 'running', 'step-delay', '22222222-2222-2222-2222-222222222222', now());
  select public.pause_execution_for_wait(
    'dw-run-past', 'dw-ne-3', 'step-delay', 'delay', '{}'::jsonb,
    'dw-org', '22222222-2222-2222-2222-222222222222', now() - interval '1 minute'
  ) into v_result;
  if coalesce(v_result->>'error', '') <> 'invalid_resume_at' then
    raise exception 'FAIL: a past resume_at must be rejected, got %', v_result->>'error';
  end if;
end $$;

-- The sweep ignores a not-yet-due wait, then resumes the due one: checkpoint
-- row completed with the recorded output, execution pending, context merged
-- like a normal node completion with protected keys re-pinned, wait fields
-- cleared.
do $$
declare
  v_resumed jsonb;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  select public.resume_due_delay_waits(25) into v_resumed;
  if exists (select 1 from jsonb_array_elements(v_resumed) e where e->>'id' = 'dw-run') then
    raise exception 'FAIL: a not-yet-due wait must not be resumed';
  end if;

  update public.executions set resume_at = now() - interval '1 second' where id = 'dw-run';

  select public.resume_due_delay_waits(25) into v_resumed;
  if not exists (select 1 from jsonb_array_elements(v_resumed) e where e->>'id' = 'dw-run') then
    raise exception 'FAIL: a due delay wait must be resumed';
  end if;
  if (select status from public.executions where id = 'dw-run') is distinct from 'pending'
     or (select wait_kind from public.executions where id = 'dw-run') is not null
     or (select resume_at from public.executions where id = 'dw-run') is not null
     or (select resume_token from public.executions where id = 'dw-run') is not null
     or (select current_node_id from public.executions where id = 'dw-run') is not null then
    raise exception 'FAIL: the resumed execution must be pending with wait fields and token cleared';
  end if;
  if (select context->'step-delay'->>'delayedAt' from public.executions where id = 'dw-run') is null
     or (select context->'triggerData'->>'a' from public.executions where id = 'dw-run') is distinct from '1'
     or (select context->>'__laylaflow_secret' from public.executions where id = 'dw-run') is distinct from 'kept' then
    raise exception 'FAIL: the resumed context must carry the delay output with protected keys re-pinned';
  end if;
  if not exists (
    select 1 from public.node_executions
    where id = 'dw-ne-1' and status = 'success' and output->>'delayedAt' is not null
  ) then
    raise exception 'FAIL: the resumed sweep must complete the wait checkpoint row with its recorded output';
  end if;

  -- A second sweep run over the same rows resumes nothing (idempotent).
  select public.resume_due_delay_waits(25) into v_resumed;
  if jsonb_array_length(v_resumed) <> 0 then
    raise exception 'FAIL: the sweep must be idempotent once the wait is resumed';
  end if;
end $$;

delete from public.node_executions where execution_id = 'dw-run';
delete from public.executions where id = 'dw-run';
delete from public.workflows where id = 'dw-wf';
delete from public.projects where id = 'dw-proj';
delete from public.organizations where id = 'dw-org';

do $$ begin raise notice 'PASS: durable delays (columns/index/RPC structure, lease-fenced pause, waiting checkpoint row, due-only resume with recorded output and protected context keys, idempotent sweep)'; end $$;
