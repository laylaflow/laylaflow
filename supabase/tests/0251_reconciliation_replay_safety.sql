-- Migration 0251: reconciliation decisions update the node checkpoint atomically.
begin;
select set_config('request.jwt.claim.role','service_role',true);
do $$
declare
  suffix text := replace(gen_random_uuid()::text,'-','');
  org_id text := 'reconcile-checkpoint-org-'||suffix;
  project_id text := 'reconcile-checkpoint-project-'||suffix;
  workflow_id text := 'reconcile-checkpoint-workflow-'||suffix;
  execution_id text := 'reconcile-checkpoint-exec-'||suffix;
  success_node_id text := 'reconcile-success-node-'||suffix;
  failed_node_id text := 'reconcile-failed-node-'||suffix;
  multi_node_id text := 'reconcile-multi-node-'||suffix;
  actor_id uuid := gen_random_uuid();
  result jsonb;
  attempt_a uuid;
  attempt_b uuid;
  finish_result boolean;
begin
  insert into public.organizations(id,name,slug) values(org_id,'Reconciliation checkpoint test',org_id);
  insert into public.projects(id,name,org_id) values(project_id,'Reconciliation checkpoint project',org_id);
  insert into public.workflows(id,name,project_id,definition)
    values(workflow_id,'Reconciliation checkpoint workflow',project_id,'{"nodes":[],"edges":[],"variables":[]}'::jsonb);
  insert into public.executions(id,workflow_id,project_id,status,started_at,finished_at)
    values(execution_id,workflow_id,project_id,'failed',now(),now());
  insert into public.node_executions(id,execution_id,node_id,node_type,status,input,output,error,started_at,finished_at)
  values
    (success_node_id,execution_id,'success-step','slack_message','error','{}'::jsonb,'{}'::jsonb,'{"code":"PROVIDER_OUTCOME_UNKNOWN","retryable":false}'::jsonb,now(),now()),
    (failed_node_id,execution_id,'failed-step','integration_action','error','{}'::jsonb,'{}'::jsonb,'"sealed-error-envelope"'::jsonb,now(),now()),
    (multi_node_id,execution_id,'multi-step','integration_action','error','{}'::jsonb,'{}'::jsonb,'{"code":"PROVIDER_OUTCOME_UNKNOWN","retryable":false}'::jsonb,now(),now());

  insert into public.external_write_ledger(execution_id,node_id,node_execution_id,write_key,org_id,operation,status)
  values
    (execution_id,'success-step',success_node_id,'write-success',org_id,'send_message','in_flight'),
    (execution_id,'failed-step',failed_node_id,'write-failed',org_id,'create_issue','in_flight'),
    (execution_id,'multi-step',multi_node_id,'write-multi-1',org_id,'send_message','in_flight'),
    (execution_id,'multi-step',multi_node_id,'write-multi-2',org_id,'send_message','in_flight');

  result := public.record_provider_action_reconciliation(execution_id,success_node_id,org_id,actor_id,'confirmed_succeeded','provider-msg-1','PROVIDER_OUTCOME_UNKNOWN');
  if result->>'decision'<>'confirmed_succeeded' or (result->>'node_checkpoint_updated')::boolean is not true then
    raise exception 'confirmed success did not update checkpoint: %',result;
  end if;
  if (select status from public.node_executions where id=success_node_id)<>'success' then
    raise exception 'confirmed success must become a successful checkpoint';
  end if;
  if (select status from public.external_write_ledger where node_execution_id=success_node_id)<>'done' then
    raise exception 'confirmed success must close the matching ledger claim';
  end if;

  select claim_token into attempt_a from public.external_write_ledger where node_execution_id=failed_node_id;
  if attempt_a is null then raise exception 'initial attempt token must exist'; end if;

  result := public.record_provider_action_reconciliation(execution_id,failed_node_id,org_id,actor_id,'confirmed_not_performed','provider-lookup-2','PROVIDER_OUTCOME_UNKNOWN');
  if result->>'decision'<>'confirmed_not_performed' then raise exception 'confirmed non-performance not recorded: %',result; end if;
  if (select status from public.node_executions where id=failed_node_id)<>'error'
     or (select error->>'code' from public.node_executions where id=failed_node_id)<>'OPERATOR_CONFIRMED_NOT_PERFORMED' then
    raise exception 'confirmed non-performance must become a definitive failed checkpoint';
  end if;
  if (select status from public.external_write_ledger where node_execution_id=failed_node_id)<>'failed'
     or (select claim_token from public.external_write_ledger where node_execution_id=failed_node_id) is not null then
    raise exception 'confirmed non-performance must invalidate the previous attempt token';
  end if;

  result := public.claim_external_write(execution_id,'failed-step','write-failed',org_id,'create_issue',failed_node_id);
  if result->>'state'<>'claimed' then raise exception 'explicit retry must acquire a fresh attempt: %',result; end if;
  attempt_b := (result->>'claim_token')::uuid;
  if attempt_b is null or attempt_b=attempt_a then raise exception 'retry must receive a distinct attempt token'; end if;
  finish_result := public.finish_external_write(execution_id,'failed-step','write-failed',attempt_a,'done','{}'::jsonb,null);
  if finish_result then raise exception 'late completion from attempt A must be fenced'; end if;
  if (select status from public.external_write_ledger where node_execution_id=failed_node_id)<>'in_flight'
     or (select claim_token from public.external_write_ledger where node_execution_id=failed_node_id)<>attempt_b then
    raise exception 'stale attempt A must not mutate attempt B';
  end if;
  finish_result := public.finish_external_write(execution_id,'failed-step','write-failed',attempt_b,'done','{"id":"provider-2"}'::jsonb,null);
  if not finish_result then raise exception 'current attempt B must be allowed to finish'; end if;

  result := public.record_provider_action_reconciliation(execution_id,multi_node_id,org_id,actor_id,'confirmed_succeeded','one-reference-only','PROVIDER_OUTCOME_UNKNOWN');
  if result->>'error'<>'multiple_external_writes' then raise exception 'multiple writes must not be bulk reconciled: %',result; end if;
  if (select status from public.node_executions where id=multi_node_id)<>'error' then
    raise exception 'multiple ambiguous writes must remain blocked';
  end if;
  if exists(select 1 from public.provider_action_reconciliation_events where node_execution_id=multi_node_id) then
    raise exception 'rejected bulk reconciliation must not create an audit decision';
  end if;
end;
$$;
rollback;
