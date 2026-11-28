-- Atomic parallel-wave start regression. All fixtures are rolled back.
begin;
do $$
declare
  suffix text := replace(gen_random_uuid()::text, '-', '');
  org_id text := 'test-parallel-wave-org-' || suffix;
  project_id text := 'test-parallel-wave-project-' || suffix;
  workflow_id text := 'test-parallel-wave-workflow-' || suffix;
  v_execution_id text := 'test-parallel-wave-exec-' || suffix;
  v_wrong_execution_id text := 'test-parallel-wave-wrong-' || suffix;
  worker_id uuid := gen_random_uuid();
  wrong_worker_id uuid := gen_random_uuid();
  started boolean;
begin
  insert into public.organizations(id, name, slug) values (org_id, 'Parallel wave test', org_id);
  insert into public.projects(id, name, org_id) values (project_id, 'Parallel wave project', org_id);
  insert into public.workflows(id, name, project_id, definition) values (workflow_id, 'Parallel wave workflow', project_id, '{"nodes":[],"edges":[]}'::jsonb);
  insert into public.executions(id, workflow_id, project_id, status, started_at, worker_lease_id)
  values
    (v_execution_id, workflow_id, project_id, 'running', now(), worker_id),
    (v_wrong_execution_id, workflow_id, project_id, 'running', now(), worker_id);

  started := public.begin_parallel_node_executions(
    v_execution_id, worker_id,
    array['formula-a','formula-b'],
    array['nodeexec-a-' || suffix,'nodeexec-b-' || suffix],
    array['formula','condition'],
    array['{"expression":"1"}'::jsonb,'{"expression":"2"}'::jsonb]
  );
  if started is distinct from true then raise exception 'valid current lease must start the complete wave'; end if;
  if (select count(*) from public.node_executions where public.node_executions.execution_id = v_execution_id and status = 'running') <> 2 then
    raise exception 'both parallel node records must be inserted atomically';
  end if;

  started := public.begin_parallel_node_executions(
    v_wrong_execution_id, wrong_worker_id,
    array['formula-c','formula-d'],
    array['nodeexec-c-' || suffix,'nodeexec-d-' || suffix],
    array['formula','formula'],
    array['{}'::jsonb,'{}'::jsonb]
  );
  if started then raise exception 'wrong lease must not start a parallel wave'; end if;
  if exists (select 1 from public.node_executions where public.node_executions.execution_id = v_wrong_execution_id) then
    raise exception 'wrong lease must not leave partial node records';
  end if;

  begin
    perform public.begin_parallel_node_executions(
      v_execution_id, worker_id,
      array['unsafe-a','unsafe-b'],
      array['nodeexec-unsafe-a-' || suffix,'nodeexec-unsafe-b-' || suffix],
      array['formula','gmail_send'],
      array['{}'::jsonb,'{}'::jsonb]
    );
    raise exception 'side-effecting node types must be refused by the parallel start RPC';
  exception when sqlstate '22023' then
    null;
  end;
  if exists (select 1 from public.node_executions where public.node_executions.execution_id = v_execution_id and node_id like 'unsafe-%') then
    raise exception 'invalid wave must roll back all node rows';
  end if;
end;
$$;
rollback;
