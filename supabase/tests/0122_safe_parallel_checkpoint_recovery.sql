-- Worker-loss recovery for deterministic pure waves and mixed side-effecting waves.
-- All fixtures are rolled back.
begin;
do $$
declare
  suffix text := replace(gen_random_uuid()::text, '-', '');
  org_id text := 'test-parallel-recovery-org-' || suffix;
  project_id text := 'test-parallel-recovery-project-' || suffix;
  workflow_id text := 'test-parallel-recovery-workflow-' || suffix;
  safe_exec text := 'test-parallel-recovery-safe-' || suffix;
  mixed_exec text := 'test-parallel-recovery-mixed-' || suffix;
  old_worker uuid := gen_random_uuid();
  safe_worker uuid := gen_random_uuid();
  mixed_worker uuid := gen_random_uuid();
  claimed public.executions%rowtype;
  recovery_result text;
begin
  insert into public.organizations(id, name, slug) values (org_id, 'Parallel recovery test', org_id);
  insert into public.projects(id, name, org_id) values (project_id, 'Parallel recovery project', org_id);
  insert into public.workflows(id, name, project_id, definition) values (workflow_id, 'Parallel recovery workflow', project_id, '{"nodes":[],"edges":[]}'::jsonb);

  insert into public.executions(id, workflow_id, project_id, status, started_at, worker_lease_id, worker_heartbeat_at)
  values
    (safe_exec, workflow_id, project_id, 'running', now() - interval '10 minutes', old_worker, now() - interval '5 minutes'),
    (mixed_exec, workflow_id, project_id, 'running', now() - interval '10 minutes', old_worker, now() - interval '5 minutes');

  insert into public.node_executions(id, execution_id, node_id, node_type, status, started_at, worker_lease_id)
  values
    ('safe-formula-' || suffix, safe_exec, 'formula-a', 'formula', 'running', now() - interval '2 minutes', old_worker),
    ('safe-transform-' || suffix, safe_exec, 'transform-b', 'transform', 'running', now() - interval '2 minutes', old_worker),
    ('mixed-formula-' || suffix, mixed_exec, 'formula-a', 'formula', 'running', now() - interval '2 minutes', old_worker),
    ('mixed-email-' || suffix, mixed_exec, 'send-email', 'gmail_send', 'running', now() - interval '2 minutes', old_worker);

  select * into claimed from public.claim_execution(safe_exec, safe_worker, 90);
  if claimed.id is distinct from safe_exec or claimed.worker_lease_id is distinct from safe_worker then
    raise exception 'new worker did not reclaim stale pure-wave execution';
  end if;
  recovery_result := public.reconcile_stale_execution(safe_exec, safe_worker);
  if recovery_result <> 'safe_to_resume' then
    raise exception 'pure-node wave should recover safely, got %', recovery_result;
  end if;
  if (select status from public.executions where id = safe_exec) <> 'running'
     or (select worker_lease_id from public.executions where id = safe_exec) is distinct from safe_worker then
    raise exception 'safe recovery must preserve running state and the replacement lease';
  end if;
  if (select count(*) from public.node_executions
      where execution_id = safe_exec
        and status = 'error'
        and error->>'code' = 'PARALLEL_WAVE_INTERRUPTED_SAFE'
        and error->>'outcome' = 'not_committed') <> 2 then
    raise exception 'all interrupted pure nodes must be marked safe to recompute';
  end if;

  select * into claimed from public.claim_execution(mixed_exec, mixed_worker, 90);
  if claimed.id is distinct from mixed_exec or claimed.worker_lease_id is distinct from mixed_worker then
    raise exception 'new worker did not reclaim stale mixed-wave execution';
  end if;
  recovery_result := public.reconcile_stale_execution(mixed_exec, mixed_worker);
  if recovery_result <> 'ambiguous_failed' then
    raise exception 'mixed pure/write wave must fail closed, got %', recovery_result;
  end if;
  if (select status from public.executions where id = mixed_exec) <> 'failed' then
    raise exception 'mixed side-effecting wave must fail the execution';
  end if;
  if (select count(*) from public.node_executions
      where execution_id = mixed_exec
        and status = 'error'
        and error->>'code' = 'WORKER_CRASH_DURING_NODE'
        and error->>'outcome' = 'unknown') <> 2 then
    raise exception 'mixed wave must preserve unknown outcomes for every in-flight node';
  end if;
end;
$$;
rollback;
