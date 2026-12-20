-- Breakpoint pause + release regression. All fixtures are rolled back.
begin;
-- These RPCs are service-role only; the test acts as the service role.
select set_config('request.jwt.claim.role', 'service_role', true);
do $$
declare
  suffix text := replace(gen_random_uuid()::text, '-', '');
  org_id text := 'test-breakpoint-org-' || suffix;
  project_id text := 'test-breakpoint-project-' || suffix;
  workflow_id text := 'test-breakpoint-workflow-' || suffix;
  v_execution_id text := 'test-breakpoint-exec-' || suffix;
  v_wrong_execution_id text := 'test-breakpoint-wrong-' || suffix;
  worker_id uuid := gen_random_uuid();
  wrong_worker_id uuid := gen_random_uuid();
  paused jsonb;
  released jsonb;
  snapshot jsonb;
  definition jsonb := jsonb_build_object(
    'nodes', jsonb_build_array(
      jsonb_build_object('id', 'start', 'type', 'manual_trigger', 'data', jsonb_build_object()),
      jsonb_build_object('id', 'bp-step', 'type', 'slack_message', 'data', jsonb_build_object('breakpoint', true, 'channel', '#ops'))
    ),
    'edges', '[]'::jsonb
  );
begin
  insert into public.organizations(id, name, slug) values (org_id, 'Breakpoint test', org_id);
  insert into public.projects(id, name, org_id) values (project_id, 'Breakpoint project', org_id);
  insert into public.workflows(id, name, project_id, definition) values (workflow_id, 'Breakpoint workflow', project_id, '{"nodes":[],"edges":[]}'::jsonb);
  insert into public.executions(id, workflow_id, project_id, status, started_at, worker_lease_id, workflow_definition, current_node_id)
  values
    (v_execution_id, workflow_id, project_id, 'running', now(), worker_id, definition, 'bp-step'),
    (v_wrong_execution_id, workflow_id, project_id, 'running', now(), wrong_worker_id, definition, 'bp-step');

  -- A debug run parks at the breakpoint: waiting row recorded, execution
  -- waiting with wait_kind 'breakpoint', lease released, and the breakpoint
  -- stripped from the run's snapshot so the release cannot pause again.
  paused := public.pause_execution_for_breakpoint(
    v_execution_id, 'nodeexec-bp-' || suffix, 'bp-step', 'slack_message',
    jsonb_build_object('channel', '#ops'), org_id, worker_id
  );
  if paused is distinct from jsonb_build_object('wait', jsonb_build_object(
    'execution_id', v_execution_id, 'node_id', 'bp-step', 'wait_kind', 'breakpoint'
  )) then
    raise exception 'valid lease must park the debug run at the breakpoint';
  end if;
  if (select status from public.executions where id = v_execution_id) <> 'waiting' then
    raise exception 'the execution must be waiting at the breakpoint';
  end if;
  if (select wait_kind from public.executions where id = v_execution_id) is distinct from 'breakpoint' then
    raise exception 'the execution must record wait_kind breakpoint';
  end if;
  if (select worker_lease_id from public.executions where id = v_execution_id) is not null then
    raise exception 'the pause must release the worker lease';
  end if;
  if (select count(*) from public.node_executions where execution_id = v_execution_id and node_id = 'bp-step' and status = 'waiting') <> 1 then
    raise exception 'the pause must record a waiting node row';
  end if;
  snapshot := (select workflow_definition from public.executions where id = v_execution_id);
  if (snapshot->'nodes'->1->'data') ? 'breakpoint' then
    raise exception 'the pause must strip the breakpoint from the run snapshot';
  end if;
  if (snapshot->'nodes'->1->'data'->>'channel') is distinct from '#ops' then
    raise exception 'the pause must keep the rest of the node data intact';
  end if;

  -- A stale lease (the first execution's worker) must never park this run.
  paused := public.pause_execution_for_breakpoint(
    v_wrong_execution_id, 'nodeexec-wrong-' || suffix, 'bp-step', 'slack_message',
    '{}'::jsonb, org_id, worker_id
  );
  if paused->>'error' is distinct from 'execution_lease_lost' then
    raise exception 'a mismatched lease must not park the debug run';
  end if;
  if exists (select 1 from public.node_executions where execution_id = v_wrong_execution_id) then
    raise exception 'a refused pause must not leave a node row';
  end if;

  -- Releasing settles the pause attempt and reopens the run for the worker.
  released := public.resume_execution_from_breakpoint(v_execution_id, 'bp-step', org_id);
  if released->'should_resume' is distinct from 'true'::jsonb then
    raise exception 'releasing a parked debug run must resume it';
  end if;
  if (select status from public.executions where id = v_execution_id) <> 'pending' then
    raise exception 'the release must return the execution to pending';
  end if;
  if (select wait_kind from public.executions where id = v_execution_id) is not null then
    raise exception 'the release must clear wait_kind';
  end if;
  if (select status from public.node_executions where execution_id = v_execution_id and node_id = 'bp-step' and status = 'error') <> 'error' then
    raise exception 'the release must settle the paused node row';
  end if;
  if (select error->>'code' from public.node_executions where execution_id = v_execution_id and node_id = 'bp-step' and status = 'error') is distinct from 'BREAKPOINT_RESUMED' then
    raise exception 'the settled pause row must record BREAKPOINT_RESUMED';
  end if;

  -- Releasing again (the run is no longer waiting) must be refused.
  released := public.resume_execution_from_breakpoint(v_execution_id, 'bp-step', org_id);
  if released->>'error' is distinct from 'execution_not_waiting' then
    raise exception 'a run that is not waiting must refuse the release';
  end if;
end;
$$;
rollback;
