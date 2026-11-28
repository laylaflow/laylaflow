-- Run against disposable local Supabase/PostgreSQL after applying migrations.
-- Fixtures are rolled back; no live data is touched.
begin;
do $$
declare
  v_suffix text := replace(gen_random_uuid()::text, '-', '');
  v_org text := 'test-skip-org-' || v_suffix;
  v_project text := 'test-skip-project-' || v_suffix;
  v_workflow text := 'test-skip-workflow-' || v_suffix;
  v_exec text := 'test-skip-exec-' || v_suffix;
  v_worker uuid := gen_random_uuid();
  v_stale_worker uuid := gen_random_uuid();
  v_result boolean;
begin
  insert into public.organizations(id, name, slug) values (v_org, 'Skipped checkpoint test', v_org);
  insert into public.projects(id, name, org_id) values (v_project, 'Skipped checkpoint project', v_org);
  insert into public.workflows(id, name, project_id, definition)
  values (v_workflow, 'Skipped checkpoint workflow', v_project, '{"nodes":[],"edges":[],"variables":[]}'::jsonb);
  insert into public.executions(id, workflow_id, project_id, status, started_at, worker_lease_id, worker_heartbeat_at)
  values (v_exec, v_workflow, v_project, 'running', now(), v_worker, now());

  v_result := public.checkpoint_node_skipped(v_exec, 'skip-node-' || v_suffix, 'conditional-child', 'http_request', v_stale_worker);
  if v_result then raise exception 'stale worker must not write a skipped-node checkpoint'; end if;
  if exists (select 1 from public.node_executions where execution_id = v_exec) then
    raise exception 'stale worker must not insert any node checkpoint';
  end if;

  v_result := public.checkpoint_node_skipped(v_exec, 'skip-node-' || v_suffix, 'conditional-child', 'http_request', v_worker);
  if not v_result then raise exception 'current lease holder should persist a skipped-node checkpoint'; end if;
  if (select count(*) from public.node_executions where execution_id = v_exec and node_id = 'conditional-child' and status = 'skipped' and worker_lease_id = v_worker) <> 1 then
    raise exception 'current worker must persist exactly one fenced skipped-node checkpoint';
  end if;

  update public.executions set status = 'cancelled', worker_lease_id = null, worker_heartbeat_at = null where id = v_exec;
  v_result := public.checkpoint_node_skipped(v_exec, 'skip-after-cancel-' || v_suffix, 'cancelled-child', 'http_request', v_worker);
  if v_result then raise exception 'cancelled execution must not accept a skipped-node checkpoint'; end if;
end;
$$;
rollback;
