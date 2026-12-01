-- Run against a disposable local Supabase/PostgreSQL database after migration 0119.
-- Force the parent-row update to fail after the node update has run. The RPC
-- statement must roll back the node update rather than leave a split checkpoint.
begin;

create or replace function pg_temp.reject_checkpoint_parent_update()
returns trigger
language plpgsql
as $$
begin
  if current_setting('laylaflow.test_reject_checkpoint_parent_update', true) = 'on'
     and old.id like 'test-checkpoint-atomic-%' then
    raise exception 'TEST_PARENT_CHECKPOINT_WRITE_REJECTED';
  end if;
  return new;
end;
$$;

create trigger test_reject_checkpoint_parent_update
before update on public.executions
for each row execute function pg_temp.reject_checkpoint_parent_update();

do $$
declare
  suffix text := replace(gen_random_uuid()::text, '-', '');
  org_id text := 'test-checkpoint-atomic-org-' || suffix;
  project_id text := 'test-checkpoint-atomic-project-' || suffix;
  workflow_id text := 'test-checkpoint-atomic-workflow-' || suffix;
  success_execution_id text := 'test-checkpoint-atomic-success-' || suffix;
  failure_execution_id text := 'test-checkpoint-atomic-failure-' || suffix;
  success_node_execution_id text := 'test-checkpoint-atomic-success-node-' || suffix;
  failure_node_execution_id text := 'test-checkpoint-atomic-failure-node-' || suffix;
  worker_id uuid := gen_random_uuid();
  raised boolean;
  node_status text;
  node_output jsonb;
  node_error jsonb;
  execution_status text;
  execution_context jsonb;
begin
  insert into public.organizations(id, name, slug)
  values (org_id, 'Atomic checkpoint test', org_id);
  insert into public.projects(id, name, org_id)
  values (project_id, 'Atomic checkpoint test project', org_id);
  insert into public.workflows(id, name, project_id, definition)
  values (workflow_id, 'Atomic checkpoint test workflow', project_id, '{"nodes":[],"edges":[],"variables":[]}'::jsonb);

  insert into public.executions(id, workflow_id, project_id, status, started_at, worker_lease_id, context)
  values
    (success_execution_id, workflow_id, project_id, 'running', now(), worker_id, '{"before":"success"}'::jsonb),
    (failure_execution_id, workflow_id, project_id, 'running', now(), worker_id, '{"before":"failure"}'::jsonb);

  insert into public.node_executions(id, execution_id, node_id, node_type, status, started_at, worker_lease_id)
  values
    (success_node_execution_id, success_execution_id, 'success-node', 'formula', 'running', now(), worker_id),
    (failure_node_execution_id, failure_execution_id, 'failure-node', 'formula', 'running', now(), worker_id);

  perform set_config('laylaflow.test_reject_checkpoint_parent_update', 'on', true);

  raised := false;
  begin
    perform public.checkpoint_node_success(
      success_execution_id, success_node_execution_id, worker_id,
      '{"result":1}'::jsonb, '{"after":"success"}'::jsonb, 17
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'success checkpoint must raise when its parent update fails';
  end if;

  select status, output into node_status, node_output
  from public.node_executions where id = success_node_execution_id;
  select status, context into execution_status, execution_context
  from public.executions where id = success_execution_id;
  if node_status <> 'running' or node_output is distinct from '{}'::jsonb then
    raise exception 'success node update leaked despite parent update failure: status %, output %', node_status, node_output;
  end if;
  if execution_status <> 'running' or execution_context <> '{"before":"success"}'::jsonb then
    raise exception 'success parent state changed despite failed checkpoint: status %, context %', execution_status, execution_context;
  end if;

  raised := false;
  begin
    perform public.fail_node_and_execution(
      failure_execution_id, failure_node_execution_id, worker_id,
      '{"code":"TEST_FAILURE"}'::jsonb, '{"partial":true}'::jsonb, 19,
      '{"code":"TEST_EXECUTION_FAILURE"}'::jsonb
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'failure checkpoint must raise when its parent update fails';
  end if;

  select status, output, error into node_status, node_output, node_error
  from public.node_executions where id = failure_node_execution_id;
  select status, context into execution_status, execution_context
  from public.executions where id = failure_execution_id;
  if node_status <> 'running' or node_output is distinct from '{}'::jsonb or node_error is not null then
    raise exception 'failure node update leaked despite parent update failure: status %, output %, error %', node_status, node_output, node_error;
  end if;
  if execution_status <> 'running' or execution_context <> '{"before":"failure"}'::jsonb then
    raise exception 'failure parent state changed despite failed checkpoint: status %, context %', execution_status, execution_context;
  end if;

  -- A wrong lease must return false without touching either row.
  perform set_config('laylaflow.test_reject_checkpoint_parent_update', 'off', true);
  if public.checkpoint_node_success(success_execution_id, success_node_execution_id, gen_random_uuid(), '{}'::jsonb, '{}'::jsonb, 1) then
    raise exception 'wrong worker lease must be rejected';
  end if;
  if (select status from public.node_executions where id = success_node_execution_id) <> 'running' then
    raise exception 'wrong lease changed the node checkpoint';
  end if;
  if public.checkpoint_node_success(success_execution_id, success_node_execution_id, null, '{}'::jsonb, '{}'::jsonb, 1) then
    raise exception 'null worker lease must be rejected by success checkpoint';
  end if;
  if public.fail_node_and_execution(
    failure_execution_id, failure_node_execution_id, null,
    '{"code":"NULL_LEASE"}'::jsonb, '{}'::jsonb, 1, '{"code":"NULL_LEASE"}'::jsonb
  ) then
    raise exception 'null worker lease must be rejected by failure checkpoint';
  end if;
  if (select status from public.node_executions where id = failure_node_execution_id) <> 'running' then
    raise exception 'null lease changed the failure checkpoint';
  end if;
end;
$$;

rollback;
