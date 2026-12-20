-- Run only against disposable local Supabase/PostgreSQL after migrations.
-- All fixtures are rolled back. No live data is touched.
begin;
select set_config('request.jwt.claim.role', 'service_role', true);
do $$
declare
  v_suffix text := replace(gen_random_uuid()::text, '-', '');
  v_org text := 'test-reconcile-org-' || v_suffix;
  v_other_org text := 'test-reconcile-other-org-' || v_suffix;
  v_project text := 'test-reconcile-project-' || v_suffix;
  v_workflow text := 'test-reconcile-workflow-' || v_suffix;
  v_exec text := 'test-reconcile-exec-' || v_suffix;
  v_node_exec text := 'test-reconcile-node-' || v_suffix;
  v_actor uuid := gen_random_uuid();
  v_result jsonb;
begin
  insert into public.organizations(id, name, slug) values
    (v_org, 'Provider reconciliation test', v_org),
    (v_other_org, 'Provider reconciliation wrong scope test', v_other_org);
  insert into public.projects(id, name, org_id) values (v_project, 'Reconciliation project', v_org);
  insert into public.workflows(id, name, project_id, definition)
  values (v_workflow, 'Reconciliation workflow', v_project, '{"nodes":[],"edges":[],"variables":[]}'::jsonb);
  insert into public.executions(id, workflow_id, project_id, status, started_at, finished_at)
  values (v_exec, v_workflow, v_project, 'failed', now(), now());
  insert into public.node_executions(id, execution_id, node_id, node_type, status, input, output, error, started_at, finished_at)
  values (v_node_exec, v_exec, 'send-message', 'slack_message', 'error', '{}'::jsonb, '{}'::jsonb,
    '{"code":"PROVIDER_OUTCOME_UNKNOWN","retryable":false}'::jsonb, now(), now());

  v_result := public.record_provider_action_reconciliation(v_exec, v_node_exec, v_other_org, v_actor, 'confirmed_succeeded', 'slack-ts-123', 'PROVIDER_OUTCOME_UNKNOWN');
  if v_result ->> 'error' <> 'execution_not_found' then raise exception 'wrong organization must not reconcile another org execution: %', v_result; end if;

  v_result := public.record_provider_action_reconciliation(v_exec, v_node_exec, v_org, v_actor, 'confirmed_succeeded', 'slack-ts-123', 'PROVIDER_OUTCOME_UNKNOWN');
  if v_result ->> 'decision' <> 'confirmed_succeeded' or (v_result ->> 'automatic_resume')::boolean then
    raise exception 'valid reconciliation should record the decision but not resume: %', v_result;
  end if;
  if (select status from public.node_executions where id=v_node_exec)<>'success' then
    raise exception 'confirmed success must become a successful checkpoint';
  end if;

  v_result := public.record_provider_action_reconciliation(v_exec, v_node_exec, v_org, v_actor, 'confirmed_not_performed', 'lookup-confirmation', 'PROVIDER_OUTCOME_UNKNOWN');
  -- Once the first decision checkpoints the node as a success, the node is no longer ambiguous, so the duplicate
  -- is refused as node_outcome_not_ambiguous (or already_reconciled when the node was left unchanged).
  if coalesce(v_result ->> 'error', '') not in ('already_reconciled', 'node_outcome_not_ambiguous') then raise exception 'a second final decision must be rejected: %', v_result; end if;

  if (select count(*) from public.provider_action_reconciliation_events where node_execution_id = v_node_exec) <> 1 then
    raise exception 'exactly one final reconciliation event should be persisted';
  end if;
end;
$$;
rollback;
