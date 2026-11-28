-- Atomic cancellation tree regression. All fixtures are rolled back.
begin;
do $$
declare
  suffix text := replace(gen_random_uuid()::text, '-', '');
  org_id text := 'test-cancel-tree-org-' || suffix;
  project_id text := 'test-cancel-tree-project-' || suffix;
  workflow_id text := 'test-cancel-tree-workflow-' || suffix;
  root_id text := 'test-cancel-tree-root-' || suffix;
  ids text[] := array[
    'test-cancel-tree-root-' || suffix,
    'test-cancel-tree-1-' || suffix,
    'test-cancel-tree-2-' || suffix,
    'test-cancel-tree-3-' || suffix,
    'test-cancel-tree-4-' || suffix
  ];
  unrelated_id text := 'test-cancel-tree-unrelated-' || suffix;
  cancelled_count integer;
  result_count integer;
begin
  insert into public.organizations(id, name, slug) values (org_id, 'Cancel tree test', org_id);
  insert into public.projects(id, name, org_id) values (project_id, 'Cancel tree project', org_id);
  insert into public.workflows(id, name, project_id, definition) values (workflow_id, 'Cancel tree workflow', project_id, '{"nodes":[],"edges":[]}'::jsonb);

  insert into public.executions(id, workflow_id, project_id, status, started_at, parent_execution_id, parent_node_id)
  values
    (ids[1], workflow_id, project_id, 'running', now(), null, null),
    (ids[2], workflow_id, project_id, 'running', now(), ids[1], 'child-1'),
    (ids[3], workflow_id, project_id, 'waiting', now(), ids[2], 'child-2'),
    (ids[4], workflow_id, project_id, 'pending', now(), ids[3], 'child-3'),
    (ids[5], workflow_id, project_id, 'running', now(), ids[4], 'child-4'),
    (unrelated_id, workflow_id, project_id, 'running', now(), null, null);

  insert into public.node_executions(id, execution_id, node_id, node_type, status, started_at)
  values
    ('test-cancel-running-node-' || suffix, ids[2], 'in-flight-provider', 'gmail_send', 'running', now()),
    ('test-cancel-waiting-node-' || suffix, ids[3], 'approval-wait', 'human_approval', 'waiting', now());

  select count(*) into result_count from public.cancel_execution_tree(root_id);
  if result_count <> 4 then
    raise exception 'cancellation must return root plus exactly three nested levels; got %', result_count;
  end if;
  select count(*) into cancelled_count from public.executions where id = any(ids[1:4]) and status = 'cancelled';
  if cancelled_count <> 4 then
    raise exception 'root and descendants through depth three must be cancelled; got %', cancelled_count;
  end if;
  if (select status from public.executions where id = ids[5]) <> 'running' then
    raise exception 'cancellation exceeded the enforced nesting depth';
  end if;
  if (select status from public.executions where id = unrelated_id) <> 'running' then
    raise exception 'cancellation crossed into an unrelated execution';
  end if;
  if exists (
    select 1 from public.executions
    where id = any(ids[1:4])
      and (worker_lease_id is not null or worker_heartbeat_at is not null)
  ) then
    raise exception 'cancelled executions must release worker leases';
  end if;
  if not exists (
    select 1 from public.node_executions
    where execution_id = ids[2]
      and node_id = 'in-flight-provider'
      and status = 'error'
      and error->>'code' = 'EXECUTION_OUTCOME_UNKNOWN'
      and error->>'outcome' = 'unknown'
  ) then
    raise exception 'in-flight provider node must retain an ambiguous outcome after cancellation';
  end if;

  if not exists (
    select 1 from public.node_executions
    where execution_id = ids[3]
      and node_id = 'approval-wait'
      and status = 'error'
      and error->>'code' = 'EXECUTION_CANCELLED'
      and error->>'outcome' = 'not_started'
  ) then
    raise exception 'waiting node must close as not started after cancellation';
  end if;

  -- Idempotent retry must still enumerate the complete cancelled subtree.
  select count(*) into result_count from public.cancel_execution_tree(root_id);
  if result_count <> 4 then
    raise exception 'repeated cancellation must return the already-cancelled subtree';
  end if;

  -- A child can be inserted by a stale parent worker after the first tree
  -- transition. The periodic cancelled-root reconciler must catch it.
  insert into public.executions(id, workflow_id, project_id, status, started_at, parent_execution_id, parent_node_id)
  values ('test-cancel-tree-late-' || suffix, workflow_id, project_id, 'pending', now(), root_id, 'late-child');
  if public.reconcile_cancelled_execution_trees(100) < 1 then
    raise exception 'late child of a cancelled root must be discovered';
  end if;
  if (select status from public.executions where id = 'test-cancel-tree-late-' || suffix) <> 'cancelled' then
    raise exception 'late child of a cancelled root must be cancelled';
  end if;

  -- A timed-out parent is not rewritten, but its still-active descendants
  -- are cancelled through the same tree operation.
  update public.executions set status = 'timeout' where id = ids[1];
  update public.executions set status = 'running' where id = ids[2];
  select count(*) into result_count from public.cancel_execution_tree(root_id);
  if (select status from public.executions where id = ids[1]) <> 'timeout'
     or (select status from public.executions where id = ids[2]) <> 'cancelled' then
    raise exception 'timeout reconciliation must preserve root timeout and cancel descendants';
  end if;
end;
$$;
rollback;
