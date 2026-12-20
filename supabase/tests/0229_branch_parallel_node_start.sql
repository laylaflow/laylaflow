-- Atomic branch-wave start regression. All fixtures are rolled back.
begin;
do $$
declare
  suffix text := replace(gen_random_uuid()::text, '-', '');
  org_id text := 'test-branch-wave-org-' || suffix;
  project_id text := 'test-branch-wave-project-' || suffix;
  workflow_id text := 'test-branch-wave-workflow-' || suffix;
  v_execution_id text := 'test-branch-wave-exec-' || suffix;
  v_wrong_execution_id text := 'test-branch-wave-wrong-' || suffix;
  worker_id uuid := gen_random_uuid();
  wrong_worker_id uuid := gen_random_uuid();
  started boolean;
begin
  insert into public.organizations(id, name, slug) values (org_id, 'Branch wave test', org_id);
  insert into public.projects(id, name, org_id) values (project_id, 'Branch wave project', org_id);
  insert into public.workflows(id, name, project_id, definition) values (workflow_id, 'Branch wave workflow', project_id, '{"nodes":[],"edges":[]}'::jsonb);
  insert into public.executions(id, workflow_id, project_id, status, started_at, worker_lease_id)
  values
    (v_execution_id, workflow_id, project_id, 'running', now(), worker_id),
    (v_wrong_execution_id, workflow_id, project_id, 'running', now(), wrong_worker_id);

  -- A mixed wave of a pure transform and two provider branch steps starts
  -- atomically under the current lease.
  started := public.begin_branch_node_executions(
    v_execution_id, worker_id,
    array['formula-a','slack-b','http-c'],
    array['nodeexec-a-' || suffix,'nodeexec-b-' || suffix,'nodeexec-c-' || suffix],
    array['formula','slack_message','http_request'],
    array['{"expression":"1"}'::jsonb,'{"channel":"#ops"}'::jsonb,'{"url":"https://example.com"}'::jsonb]
  );
  if started is distinct from true then raise exception 'valid current lease must start the complete branch wave'; end if;
  if (select count(*) from public.node_executions where public.node_executions.execution_id = v_execution_id and status = 'running') <> 3 then
    raise exception 'all three branch wave records must be inserted atomically';
  end if;

  -- A wrong lease must never start a wave or leave partial node records.
  -- (worker_id holds the lease of the other execution; wrong_worker_id is this execution's own lease.)
  started := public.begin_branch_node_executions(
    v_wrong_execution_id, worker_id,
    array['branch-c','branch-d'],
    array['nodeexec-c-' || suffix,'nodeexec-d-' || suffix],
    array['http_request','spreadsheet'],
    array['{}'::jsonb,'{}'::jsonb]
  );
  if started then raise exception 'wrong lease must not start a branch wave'; end if;
  if exists (select 1 from public.node_executions where public.node_executions.execution_id = v_wrong_execution_id) then
    raise exception 'wrong lease must not leave partial node records';
  end if;

  -- A node type outside the branch-wave allowlist is refused and the whole
  -- wave rolls back (a pause-capable step can never run concurrently).
  begin
    perform public.begin_branch_node_executions(
      v_execution_id, worker_id,
      array['unsafe-a','unsafe-b'],
      array['nodeexec-unsafe-a-' || suffix,'nodeexec-unsafe-b-' || suffix],
      array['formula','human_approval'],
      array['{}'::jsonb,'{}'::jsonb]
    );
    raise exception 'pause-capable node types must be refused by the branch wave start RPC';
  exception when sqlstate '22023' then
    null;
  end;
  if exists (select 1 from public.node_executions where public.node_executions.execution_id = v_execution_id and node_id like 'unsafe-%') then
    raise exception 'invalid branch wave must roll back all node rows';
  end if;

  -- A sub-workflow (child-run machinery of its own) is refused too.
  begin
    perform public.begin_branch_node_executions(
      v_execution_id, worker_id,
      array['child-a','child-b'],
      array['nodeexec-child-a-' || suffix,'nodeexec-child-b-' || suffix],
      array['http_request','sub_workflow'],
      array['{}'::jsonb,'{}'::jsonb]
    );
    raise exception 'sub-workflow node types must be refused by the branch wave start RPC';
  exception when sqlstate '22023' then
    null;
  end;
  if exists (select 1 from public.node_executions where public.node_executions.execution_id = v_execution_id and node_id like 'child-%') then
    raise exception 'invalid sub-workflow wave must roll back all node rows';
  end if;
end;
$$;
rollback;
