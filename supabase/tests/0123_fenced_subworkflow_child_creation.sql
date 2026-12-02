-- Child creation must serialize with parent cancellation and remain idempotent.
-- All fixtures are rolled back.
begin;
do $$
declare
  suffix text := replace(gen_random_uuid()::text, '-', '');
  org_id text := 'test-child-fence-org-' || suffix;
  project_id text := 'test-child-fence-project-' || suffix;
  workflow_id text := 'test-child-fence-workflow-' || suffix;
  parent_id text := 'test-child-fence-parent-' || suffix;
  child_id text := 'exec-child-fence-' || suffix;
  duplicate_id text := 'exec-child-fence-duplicate-' || suffix;
  late_id text := 'exec-child-fence-late-' || suffix;
  worker_id uuid := gen_random_uuid();
  created_id text;
  duplicate_created_id text;
  rejected boolean := false;
begin
  insert into public.organizations(id, name, slug) values (org_id, 'Child fence test', org_id);
  insert into public.projects(id, name, org_id) values (project_id, 'Child fence project', org_id);
  insert into public.workflows(id, name, project_id, definition) values (workflow_id, 'Child fence workflow', project_id, '{"nodes":[],"edges":[]}'::jsonb);
  insert into public.executions(id, workflow_id, project_id, status, started_at, worker_lease_id, current_node_id)
  values (parent_id, workflow_id, project_id, 'running', now(), worker_id, 'subflow-node');
  insert into public.node_executions(id, execution_id, node_id, node_type, status, started_at, worker_lease_id)
  values ('child-fence-parent-node-' || suffix, parent_id, 'subflow-node', 'sub_workflow', 'running', now(), worker_id);

  created_id := public.create_subworkflow_execution(
    child_id, workflow_id, project_id, 1, '{"nodes":[],"edges":[]}'::jsonb, 300000,
    null, ('{"parentExecutionId":"' || parent_id || '","parentNodeId":"subflow-node"}')::jsonb,
    'subworkflow:' || suffix, repeat('a', 64), parent_id, 'subflow-node', worker_id
  );
  if created_id <> child_id then raise exception 'first child creation must return the newly inserted child id'; end if;

  duplicate_created_id := public.create_subworkflow_execution(
    duplicate_id, workflow_id, project_id, 1, '{"nodes":[],"edges":[]}'::jsonb, 300000,
    null, ('{"parentExecutionId":"' || parent_id || '","parentNodeId":"subflow-node"}')::jsonb,
    'subworkflow:' || suffix, repeat('a', 64), parent_id, 'subflow-node', worker_id
  );
  if duplicate_created_id <> child_id then raise exception 'same idempotency key must return the original child id'; end if;
  if (select count(*) from public.executions where parent_execution_id = parent_id and parent_node_id = 'subflow-node') <> 1 then
    raise exception 'idempotent child creation must insert exactly one child';
  end if;

  perform 1 from public.cancel_execution_tree(parent_id);
  if (select status from public.executions where id = child_id) <> 'cancelled' then
    raise exception 'parent cancellation must include the atomically created child';
  end if;

  begin
    perform public.create_subworkflow_execution(
      late_id, workflow_id, project_id, 1, '{"nodes":[],"edges":[]}'::jsonb, 300000,
      null, ('{"parentExecutionId":"' || parent_id || '","parentNodeId":"subflow-node"}')::jsonb,
      'subworkflow:late:' || suffix, repeat('b', 64), parent_id, 'subflow-node', worker_id
    );
  exception when sqlstate '55000' then
    rejected := true;
  end;
  if not rejected then raise exception 'child creation after parent cancellation must be fenced'; end if;
  if exists (select 1 from public.executions where id = late_id) then
    raise exception 'rejected late child must not leave a pending execution row';
  end if;
end;
$$;
rollback;
