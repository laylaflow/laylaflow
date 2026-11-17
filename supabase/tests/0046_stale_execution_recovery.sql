-- Run against disposable local Supabase/PostgreSQL after applying migrations.
-- All fixtures are rolled back; no live data is touched.
begin;
do $$
declare
  v_suffix text := replace(gen_random_uuid()::text, '-', '');
  v_org text := 'test-recovery-org-' || v_suffix;
  v_project text := 'test-recovery-project-' || v_suffix;
  v_workflow text := 'test-recovery-workflow-' || v_suffix;
  v_safe_exec text := 'test-recovery-safe-' || v_suffix;
  v_skip_node_exec text := 'test-recovery-skip-' || v_suffix;
  v_begin_exec text := 'test-recovery-begin-' || v_suffix;
  v_ambiguous_exec text := 'test-recovery-ambiguous-' || v_suffix;
  v_nested_parent_exec text := 'test-recovery-nested-parent-' || v_suffix;
  v_nested_child_exec text := 'test-recovery-nested-child-' || v_suffix;
  v_worker uuid := gen_random_uuid();
  v_safe_recovery_worker uuid := gen_random_uuid();
  v_ambiguous_recovery_worker uuid := gen_random_uuid();
  v_nested_recovery_worker uuid := gen_random_uuid();
  v_wrong_worker uuid := gen_random_uuid();
  v_claimed public.executions%rowtype;
  v_result text;
  v_status text;
  v_node_status text;
  v_error jsonb;
  v_saved_context jsonb;
  v_saved_lease uuid;
  v_saved_heartbeat timestamptz;
begin
  insert into public.organizations(id, name, slug)
  values (v_org, 'Execution recovery test', v_org);
  insert into public.projects(id, name, org_id)
  values (v_project, 'Execution recovery test project', v_org);
  insert into public.workflows(id, name, project_id, definition)
  values (v_workflow, 'Execution recovery test workflow', v_project, '{"nodes":[],"edges":[],"variables":[]}'::jsonb);

  -- Node creation must be fenced atomically by the current worker lease.
  insert into public.executions(id, workflow_id, project_id, status, started_at, worker_lease_id, worker_heartbeat_at)
  values (v_begin_exec, v_workflow, v_project, 'running', now(), v_worker, now());
  if public.begin_node_execution(v_begin_exec, 'node-wrong-' || v_suffix, 'wrong-worker-node', 'http_request', '{}'::jsonb, v_wrong_worker) then
    raise exception 'stale/wrong worker must not start a node';
  end if;
  if exists (select 1 from public.node_executions where execution_id = v_begin_exec) then
    raise exception 'wrong worker must not insert a node execution';
  end if;
  if not public.begin_node_execution(v_begin_exec, 'node-right-' || v_suffix, 'right-worker-node', 'http_request', '{}'::jsonb, v_worker) then
    raise exception 'current lease holder should start a node';
  end if;
  if (select count(*) from public.node_executions where execution_id = v_begin_exec and status = 'running' and worker_lease_id = v_worker) <> 1 then
    raise exception 'fenced node start must persist exactly one running node';
  end if;

  -- A stale execution with no running node can safely rebuild the DAG from
  -- durable success/skipped checkpoints.
  insert into public.executions(id, workflow_id, project_id, status, started_at, worker_lease_id, worker_heartbeat_at)
  values (v_safe_exec, v_workflow, v_project, 'running', now() - interval '10 minutes', v_worker, now() - interval '5 minutes');
  -- Persist a successful condition node checkpoint before simulating a worker
  -- crash. Recovery must preserve the selected branch/output and not replay it.
  insert into public.node_executions(id, execution_id, node_id, node_type, status, output, started_at, finished_at, worker_lease_id)
  values ('node-checkpoint-' || v_suffix, v_safe_exec, 'condition-1', 'condition', 'success', '{"branch":"true","value":7}'::jsonb, now() - interval '8 minutes', now() - interval '7 minutes', v_worker);
  update public.executions set context = '{"condition-1":{"branch":"true","value":7},"value":7}'::jsonb where id = v_safe_exec;

  -- Simulate the real worker-crash lifecycle: a new worker must first reclaim
  -- the expired lease, then reconcile using the newly persisted lease token.
  select * into v_claimed
  from public.claim_execution(v_safe_exec, v_safe_recovery_worker, 90);
  if v_claimed.id is distinct from v_safe_exec
     or v_claimed.worker_lease_id is distinct from v_safe_recovery_worker then
    raise exception 'recovery worker failed to claim the stale safe execution';
  end if;
  v_result := public.reconcile_stale_execution(v_safe_exec, v_safe_recovery_worker);
  if v_result <> 'safe_to_resume' then raise exception 'expected safe_to_resume, got %', v_result; end if;
  if (select status from public.executions where id = v_safe_exec) <> 'running' then
    raise exception 'safe recovery must not change execution status';
  end if;
  if (select count(*) from public.node_executions where execution_id = v_safe_exec and node_id = 'condition-1' and status = 'success' and output->>'branch' = 'true') <> 1 then
    raise exception 'safe recovery must preserve the durable branch checkpoint';
  end if;
  select context into v_saved_context from public.executions where id = v_safe_exec;
  if v_saved_context->>'value' <> '7' or v_saved_context->'condition-1'->>'branch' <> 'true' then
    raise exception 'safe recovery must preserve the execution context checkpoint: %', v_saved_context;
  end if;

  -- A skipped branch checkpoint must persist the exact routing explanation
  -- atomically and reject a worker that does not own the recovered lease.
  if not public.checkpoint_node_skipped(
    v_safe_exec, v_skip_node_exec, 'branch-false-node', 'http_request',
    v_safe_recovery_worker,
    jsonb_build_object(
      'code', 'BRANCH_NOT_SELECTED',
      'sourceNodeId', 'condition-1',
      'selectedBranch', 'true',
      'skippedHandle', 'false',
      'message', 'Branch false was not selected by condition-1.'
    )
  ) then
    raise exception 'current worker must persist an explainable skipped checkpoint';
  end if;
  select error into v_error from public.node_executions
  where id = v_skip_node_exec and execution_id = v_safe_exec;
  if v_error->>'code' <> 'BRANCH_NOT_SELECTED'
     or v_error->>'sourceNodeId' <> 'condition-1'
     or v_error->>'selectedBranch' <> 'true'
     or v_error->>'skippedHandle' <> 'false' then
    raise exception 'skipped checkpoint did not retain its branch explanation: %', v_error;
  end if;
  if public.checkpoint_node_skipped(
    v_safe_exec, 'wrong-worker-skip-' || v_suffix, 'forged-skip', 'http_request',
    v_wrong_worker, '{"code":"BRANCH_NOT_SELECTED"}'::jsonb
  ) then
    raise exception 'a worker without the current lease must not persist a skipped checkpoint';
  end if;
  if exists (select 1 from public.node_executions where execution_id = v_safe_exec and node_id = 'forged-skip') then
    raise exception 'wrong worker must not leave a skipped checkpoint behind';
  end if;

  -- A parent interrupted while waiting on a durable child is safe to
  -- resume: the engine must reattach to this child rather than create another.
  insert into public.executions(id, workflow_id, project_id, status, started_at, worker_lease_id, worker_heartbeat_at)
  values (v_nested_parent_exec, v_workflow, v_project, 'running', now() - interval '10 minutes', v_worker, now() - interval '5 minutes');
  -- Simulate the post-0101 encrypted-at-rest representation: trigger_data
  -- is opaque ciphertext, while the dedicated relationship columns remain
  -- queryable for safe parent reattachment.
  insert into public.executions(
    id, workflow_id, project_id, status, trigger_data,
    parent_execution_id, parent_node_id, started_at
  )
  values (
    v_nested_child_exec, v_workflow, v_project, 'running',
    '"sealed:opaque-trigger-data"'::jsonb,
    v_nested_parent_exec, 'nested-node',
    now() - interval '8 minutes'
  );
  insert into public.node_executions(id, execution_id, node_id, node_type, status, started_at, worker_lease_id)
  values ('nested-node-' || v_suffix, v_nested_parent_exec, 'nested-node', 'sub_workflow', 'running', now() - interval '5 minutes', v_worker);

  select * into v_claimed
  from public.claim_execution(v_nested_parent_exec, v_nested_recovery_worker, 90);
  if v_claimed.id is distinct from v_nested_parent_exec
     or v_claimed.worker_lease_id is distinct from v_nested_recovery_worker then
    raise exception 'recovery worker failed to claim stale nested parent';
  end if;
  v_result := public.reconcile_stale_execution(v_nested_parent_exec, v_nested_recovery_worker);
  if v_result <> 'safe_to_resume' then
    raise exception 'persisted child workflow should allow safe parent recovery, got %', v_result;
  end if;
  if (select status from public.executions where id = v_nested_parent_exec) <> 'running' then
    raise exception 'nested parent should remain running after safe recovery';
  end if;
  select status, error into v_node_status, v_error
  from public.node_executions where execution_id = v_nested_parent_exec and node_id = 'nested-node';
  if v_node_status <> 'error' or v_error->>'code' <> 'SUBWORKFLOW_PARENT_RECOVERY' or v_error->>'outcome' <> 'child_persisted' then
    raise exception 'interrupted subworkflow node was not marked reattachable: status %, error %', v_node_status, v_error;
  end if;
  if (select status from public.executions where id = v_nested_child_exec) <> 'running' then
    raise exception 'safe parent recovery must not cancel or mutate its existing child';
  end if;

  -- A node left running has an ambiguous provider outcome and must fail atomically.
  insert into public.executions(id, workflow_id, project_id, status, started_at, worker_lease_id, worker_heartbeat_at, current_node_id)
  values (v_ambiguous_exec, v_workflow, v_project, 'running', now() - interval '10 minutes', v_worker, now() - interval '5 minutes', 'send-email');
  insert into public.node_executions(id, execution_id, node_id, node_type, status, started_at, worker_lease_id)
  values ('node-' || v_suffix, v_ambiguous_exec, 'send-email', 'gmail_send', 'running', now() - interval '5 minutes', v_worker);

  select * into v_claimed
  from public.claim_execution(v_ambiguous_exec, v_ambiguous_recovery_worker, 90);
  if v_claimed.id is distinct from v_ambiguous_exec
     or v_claimed.worker_lease_id is distinct from v_ambiguous_recovery_worker then
    raise exception 'recovery worker failed to claim the stale ambiguous execution';
  end if;
  v_result := public.reconcile_stale_execution(v_ambiguous_exec, v_ambiguous_recovery_worker);
  if v_result <> 'ambiguous_failed' then raise exception 'expected ambiguous_failed, got %', v_result; end if;
  select status, error into v_status, v_error from public.executions where id = v_ambiguous_exec;
  if v_status <> 'failed' or v_error->>'code' <> 'WORKER_CRASH_DURING_NODE' or v_error->>'outcome' <> 'unknown' then
    raise exception 'ambiguous execution was not safely failed: status %, error %', v_status, v_error;
  end if;
  select status, error into v_node_status, v_error from public.node_executions where execution_id = v_ambiguous_exec;
  if v_node_status <> 'error' or v_error->>'outcome' <> 'unknown' then
    raise exception 'in-flight node was not marked ambiguous: status %, error %', v_node_status, v_error;
  end if;

  v_result := public.reconcile_stale_execution(v_safe_exec, v_wrong_worker);
  if v_result <> 'lease_lost' then raise exception 'wrong lease must be rejected, got %', v_result; end if;
  -- The original crashed worker must also be fenced after a new worker reclaims the lease.
  v_result := public.reconcile_stale_execution(v_safe_exec, v_worker);
  if v_result <> 'lease_lost' then raise exception 'old worker lease must be rejected after reclaim, got %', v_result; end if;
  select worker_lease_id, worker_heartbeat_at into v_saved_lease, v_saved_heartbeat
  from public.executions where id = v_ambiguous_exec;
  if v_saved_lease is not null or v_saved_heartbeat is not null then
    raise exception 'ambiguous failed execution must release its reclaimed worker lease';
  end if;
end;
$$;
rollback;
