-- AI execution incident, repair, and post-apply outcome lifecycle (migrations 0117-0118).
-- Runs only after all migrations against the disposable local database.
begin;
select set_config('request.jwt.claim.role', 'service_role', true);

do $$
begin
  if not (select relrowsecurity from pg_class where oid='public.execution_ai_incidents'::regclass) then
    raise exception 'FAIL: execution_ai_incidents must have RLS enabled';
  end if;
  if not (select relrowsecurity from pg_class where oid='public.execution_ai_incident_events'::regclass) then
    raise exception 'FAIL: execution_ai_incident_events must have RLS enabled';
  end if;
  if has_table_privilege('anon','public.execution_ai_incidents','select')
    or has_table_privilege('authenticated','public.execution_ai_incident_events','select') then
    raise exception 'FAIL: browser roles must not read private incident tables';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid='public.executions'::regclass and tgname='execution_ai_incident_outcome_record_insert' and not tgisinternal)
    or not exists (select 1 from pg_trigger where tgrelid='public.executions'::regclass and tgname='execution_ai_incident_outcome_record_update' and not tgisinternal) then
    raise exception 'FAIL: post-repair outcome triggers are not installed for inserts and status changes';
  end if;
  if not exists (select 1 from pg_constraint where conrelid='public.execution_ai_incidents'::regclass and conname='execution_ai_incidents_outcome_consistency_check') then
    raise exception 'FAIL: incident outcome consistency constraint is missing';
  end if;
  if has_function_privilege('anon','public.record_execution_ai_incident_outcome()','execute')
    or has_function_privilege('authenticated','public.record_execution_ai_incident_outcome()','execute') then
    raise exception 'FAIL: browser roles must not execute the security-definer outcome trigger function';
  end if;
end $$;

do $$
declare
  owner_id uuid := '33333333-3333-3333-3333-333333333711';
  test_org text;
  project_id text := 'aiops-project-' || replace(gen_random_uuid()::text,'-','');
  workflow_id text := 'aiops-workflow-' || replace(gen_random_uuid()::text,'-','');
  execution_id text := 'aiops-execution-' || replace(gen_random_uuid()::text,'-','');
  stale_execution_id text := 'aiops-stale-execution-' || replace(gen_random_uuid()::text,'-','');
  expiring_execution_id text := 'aiops-expiring-execution-' || replace(gen_random_uuid()::text,'-','');
  timeout_execution_id text := 'aiops-timeout-execution-' || replace(gen_random_uuid()::text,'-','');
  outcome_execution_id text := 'aiops-outcome-execution-' || replace(gen_random_uuid()::text,'-','');
  outcome_wrong_version_id text := 'aiops-outcome-wrong-version-' || replace(gen_random_uuid()::text,'-','');
  outcome_pre_repair_id text := 'aiops-outcome-pre-repair-' || replace(gen_random_uuid()::text,'-','');
  unsafe_timeout_execution_id text := 'aiops-unsafe-timeout-execution-' || replace(gen_random_uuid()::text,'-','');
  base_definition jsonb := '{"nodes":[{"id":"http-1","type":"http_request","position":{"x":0,"y":0},"data":{"method":"GET","maxRetries":3}}],"edges":[],"variables":[]}'::jsonb;
  read_only_definition jsonb;
  diff jsonb := '[{"nodeId":"http-1","path":"data.maxRetries","before":3,"after":1,"rationale":"Reduce duplicate side-effect risk"}]'::jsonb;
  stale_diff jsonb := '[{"nodeId":"http-1","path":"data.maxRetries","before":1,"after":0,"rationale":"Disable automatic retry"}]'::jsonb;
  created jsonb;
  resolved jsonb;
  applied jsonb;
  stale_created jsonb;
  stale_resolved jsonb;
  stale_applied jsonb;
  timeout_created jsonb;
  timeout_resolved jsonb;
  timeout_applied jsonb;
  timeout_incident_id uuid;
  timeout_hash text;
  current_definition jsonb;
  expiring_created jsonb;
  expiring_resolved jsonb;
  expiring_incident_id uuid;
  expiring_hash text;
  expired_count integer;
  v_incident_id uuid;
  stale_incident_id uuid;
  proposal_hash text;
  stale_hash text;
  current_version integer;
begin
  insert into auth.users(id,email) values(owner_id,'aiops-owner@example.com');
  select org_id into test_org from public.profiles where id=owner_id;
  if test_org is null then raise exception 'FAIL: auth bootstrap did not create the organization'; end if;

  insert into public.projects(id,name,org_id) values(project_id,'AI Ops lifecycle test',test_org);
  insert into public.workflows(id,name,project_id,definition,version,is_valid,is_active)
    values(workflow_id,'AI Ops workflow',project_id,base_definition,1,true,true);
  insert into public.executions(id,workflow_id,project_id,status,workflow_version,workflow_definition,created_by)
    values(execution_id,workflow_id,project_id,'failed',1,base_definition,owner_id);

  created := public.create_execution_ai_incident(
    test_org,project_id,workflow_id,execution_id,owner_id,repeat('a',64),
    '{"summary":"HTTP node repeatedly failed","findings":[]}'::jsonb,
    diff,1
  );
  v_incident_id := (created->>'id')::uuid;
  proposal_hash := created->>'proposal_sha256';
  if v_incident_id is null or created->>'status' <> 'pending_review' or proposal_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'FAIL: incident creation did not persist a reviewable proposal: %',created;
  end if;

  resolved := public.resolve_execution_ai_incident(v_incident_id,test_org,owner_id,'approved',proposal_hash,'Reviewed');
  if resolved->>'status' <> 'approved' then raise exception 'FAIL: sole owner could not approve: %',resolved; end if;
  resolved := public.resolve_execution_ai_incident(v_incident_id,test_org,owner_id,'approved',proposal_hash,'Reviewed');
  if resolved->>'already_resolved' <> 'true' then raise exception 'FAIL: repeated approval was not idempotent: %',resolved; end if;
  if not (select self_approved from public.execution_ai_incidents where id=v_incident_id) then
    raise exception 'FAIL: sole-reviewer self approval was not recorded';
  end if;

  applied := public.apply_execution_ai_incident_repair(v_incident_id,test_org,owner_id,proposal_hash,'[{"code":"TEST_INVALID"}]'::jsonb);
  if applied->>'error' <> 'proposed_workflow_invalid' then
    raise exception 'FAIL: invalid workflow validation payload was not rejected: %',applied;
  end if;
  if not exists (select 1 from public.execution_ai_incident_events where incident_id=v_incident_id and event_type='apply_failed') then
    raise exception 'FAIL: rejected repair application was not audited';
  end if;

  applied := public.apply_execution_ai_incident_repair(v_incident_id,test_org,owner_id,proposal_hash,'[]'::jsonb);
  if applied->>'status' <> 'applied' or (applied->>'version')::integer <> 2 then
    raise exception 'FAIL: approved repair was not applied as workflow version 2: %',applied;
  end if;
  if (select (w.definition #>> '{nodes,0,data,maxRetries}')::integer from public.workflows w where w.id=workflow_id) <> 1 then
    raise exception 'FAIL: applied workflow definition does not contain the reviewed retry reduction';
  end if;

  if (select outcome_status from public.execution_ai_incidents where id=v_incident_id) <> 'awaiting_verification' then
    raise exception 'FAIL: applied repair did not enter awaiting-verification state';
  end if;
  select w.definition into current_definition from public.workflows w where w.id=workflow_id;
  -- A terminal run on a different workflow version cannot verify this repair.
  insert into public.executions(id,workflow_id,project_id,status,workflow_version,workflow_definition,created_by,started_at)
    values(outcome_wrong_version_id,workflow_id,project_id,'completed',1,base_definition,owner_id,clock_timestamp());
  -- A run that started before application cannot verify the new configuration,
  -- even if its terminal transition happens after the repair.
  insert into public.executions(id,workflow_id,project_id,status,workflow_version,workflow_definition,created_by,started_at)
    values(outcome_pre_repair_id,workflow_id,project_id,'completed',2,current_definition,owner_id,clock_timestamp()-interval '1 hour');
  if (select outcome_status from public.execution_ai_incidents where id=v_incident_id) <> 'awaiting_verification' then
    raise exception 'FAIL: pre-repair or wrong-version execution incorrectly verified the repair';
  end if;
  insert into public.executions(id,workflow_id,project_id,status,workflow_version,workflow_definition,created_by,started_at)
    values(outcome_execution_id,workflow_id,project_id,'completed',2,current_definition,owner_id,clock_timestamp());
  if (select outcome_status from public.execution_ai_incidents where id=v_incident_id) <> 'succeeded'
    or (select incident.outcome_execution_id from public.execution_ai_incidents incident where id=v_incident_id) <> outcome_execution_id then
    raise exception 'FAIL: successful post-repair execution was not linked to its incident outcome';
  end if;
  if not exists (select 1 from public.execution_ai_incident_events where incident_id=v_incident_id and event_type='outcome_recorded') then
    raise exception 'FAIL: successful repair outcome was not appended to the incident audit ledger';
  end if;

  applied := public.apply_execution_ai_incident_repair(v_incident_id,test_org,owner_id,proposal_hash,'[]'::jsonb);
  if applied->>'already_applied' <> 'true' then raise exception 'FAIL: repeated apply was not idempotent: %',applied; end if;
  select version into current_version from public.workflows where id=workflow_id;
  if current_version <> 2 then raise exception 'FAIL: idempotent apply created another workflow version'; end if;

  -- A proposal cannot overwrite a workflow changed after its base version was captured.
  insert into public.executions(id,workflow_id,project_id,status,workflow_version,workflow_definition,created_by)
    values(stale_execution_id,workflow_id,project_id,'failed',2,jsonb_set(base_definition,'{nodes,0,data,maxRetries}','1'::jsonb),owner_id);
  stale_created := public.create_execution_ai_incident(
    test_org,project_id,workflow_id,stale_execution_id,owner_id,repeat('b',64),
    '{"summary":"Second diagnosis","findings":[]}'::jsonb,
    stale_diff,2
  );
  stale_incident_id := (stale_created->>'id')::uuid;
  stale_hash := stale_created->>'proposal_sha256';
  stale_resolved := public.resolve_execution_ai_incident(stale_incident_id,test_org,owner_id,'approved',stale_hash,'Reviewed');
  if stale_resolved->>'status' <> 'approved' then raise exception 'FAIL: second proposal approval failed: %',stale_resolved; end if;

  update public.workflows set version=3,
    definition=jsonb_set(jsonb_set(base_definition,'{nodes,0,data,maxRetries}','2'::jsonb),'{nodes,0,data,method}','"POST"'::jsonb)
    where id=workflow_id;

  insert into public.executions(id,workflow_id,project_id,status,workflow_version,workflow_definition,created_by)
    values(unsafe_timeout_execution_id,workflow_id,project_id,'failed',3,
      (select w.definition from public.workflows w where w.id=workflow_id),owner_id);
  created := public.create_execution_ai_incident(
    test_org,project_id,workflow_id,unsafe_timeout_execution_id,owner_id,repeat('e',64),
    '{"summary":"Write request timeout test","findings":[]}'::jsonb,
    '[{"nodeId":"http-1","path":"data.timeout","before":30000,"after":60000,"rationale":"Attempt timeout increase"}]'::jsonb,3
  );
  if created->>'error' <> 'unsafe_timeout_change' then
    raise exception 'FAIL: write HTTP requests must not receive timeout repairs: %',created;
  end if;
  created := public.create_execution_ai_incident(
    test_org,project_id,workflow_id,unsafe_timeout_execution_id,owner_id,repeat('f',64),
    '{"summary":"Write request retry test","findings":[]}'::jsonb,
    '[{"nodeId":"http-1","path":"data.maxRetries","before":2,"after":1,"rationale":"Attempt retry reduction"}]'::jsonb,3
  );
  if created->>'error' <> 'unsafe_retry_change' then
    raise exception 'FAIL: write HTTP requests must not receive retry repair proposals: %',created;
  end if;
  stale_applied := public.apply_execution_ai_incident_repair(stale_incident_id,test_org,owner_id,stale_hash,'[]'::jsonb);
  if stale_applied->>'error' <> 'workflow_changed' then raise exception 'FAIL: stale proposal was not rejected: %',stale_applied; end if;
  if (select status from public.execution_ai_incidents where id=stale_incident_id) <> 'stale' then
    raise exception 'FAIL: stale proposal state was not persisted';
  end if;

  -- Only read-only HTTP requests may receive a bounded timeout increase.
  read_only_definition := jsonb_set(
    jsonb_set((select w.definition from public.workflows w where w.id=workflow_id),'{nodes,0,data,method}','"GET"'::jsonb),
    '{nodes,0,data,timeout}','30000'::jsonb
  );
  update public.workflows set version=4,definition=read_only_definition where id=workflow_id;
  insert into public.executions(id,workflow_id,project_id,status,workflow_version,workflow_definition,created_by)
    values(timeout_execution_id,workflow_id,project_id,'failed',4,read_only_definition,owner_id);
  timeout_created := public.create_execution_ai_incident(
    test_org,project_id,workflow_id,timeout_execution_id,owner_id,repeat('d',64),
    '{"summary":"Read-only HTTP request timed out","findings":[]}'::jsonb,
    '[{"nodeId":"http-1","path":"data.timeout","before":30000,"after":60000,"rationale":"Allow a bounded response window"}]'::jsonb,4
  );
  timeout_incident_id := (timeout_created->>'id')::uuid;
  timeout_hash := timeout_created->>'proposal_sha256';
  timeout_resolved := public.resolve_execution_ai_incident(timeout_incident_id,test_org,owner_id,'approved',timeout_hash,'Reviewed');
  if timeout_resolved->>'status' <> 'approved' then raise exception 'FAIL: read-only timeout proposal approval failed: %',timeout_resolved; end if;
  timeout_applied := public.apply_execution_ai_incident_repair(timeout_incident_id,test_org,owner_id,timeout_hash,'[]'::jsonb);
  if timeout_applied->>'status' <> 'applied' or (timeout_applied->>'version')::integer <> 5 then
    raise exception 'FAIL: read-only timeout repair was not applied as workflow version 5: %',timeout_applied;
  end if;
  if (select (w.definition #>> '{nodes,0,data,timeout}')::integer from public.workflows w where w.id=workflow_id) <> 60000 then
    raise exception 'FAIL: applied timeout repair was not persisted';
  end if;

  -- Approved proposals expire durably and produce an audit event.
  select w.definition into current_definition from public.workflows w where w.id=workflow_id;
  insert into public.executions(id,workflow_id,project_id,status,workflow_version,workflow_definition,created_by,started_at)
    values(expiring_execution_id,workflow_id,project_id,'pending',5,current_definition,owner_id,clock_timestamp());
  update public.executions set status='failed' where id=expiring_execution_id;
  if (select outcome_status from public.execution_ai_incidents where id=timeout_incident_id) <> 'failed'
    or (select incident.outcome_execution_id from public.execution_ai_incidents incident where id=timeout_incident_id) <> expiring_execution_id then
    raise exception 'FAIL: failed post-repair execution was not linked to its incident outcome';
  end if;
  expiring_created := public.create_execution_ai_incident(
    test_org,project_id,workflow_id,expiring_execution_id,owner_id,repeat('c',64),
    '{"summary":"Expiry lifecycle test","findings":[]}'::jsonb,
    '[{"nodeId":"http-1","path":"data.maxRetries","before":2,"after":1,"rationale":"Bound retries"}]'::jsonb,5
  );
  expiring_incident_id := (expiring_created->>'id')::uuid;
  expiring_hash := expiring_created->>'proposal_sha256';
  expiring_resolved := public.resolve_execution_ai_incident(expiring_incident_id,test_org,owner_id,'approved',expiring_hash,'Reviewed');
  if expiring_resolved->>'status' <> 'approved' then raise exception 'FAIL: expiry proposal approval failed: %',expiring_resolved; end if;
  execute 'alter table public.execution_ai_incidents disable trigger execution_ai_incidents_immutable_evidence';
  update public.execution_ai_incidents set expires_at=now()-interval '1 minute' where id=expiring_incident_id;
  execute 'alter table public.execution_ai_incidents enable trigger execution_ai_incidents_immutable_evidence';
  expired_count := public.expire_execution_ai_incidents(test_org);
  if expired_count < 1 or (select status from public.execution_ai_incidents where id=expiring_incident_id) <> 'expired' then
    raise exception 'FAIL: expired proposal was not reconciled';
  end if;
  if not exists (select 1 from public.execution_ai_incident_events where incident_id=expiring_incident_id and event_type='expired') then
    raise exception 'FAIL: expiration event was not appended';
  end if;

  -- Evidence and append-only audit events cannot be rewritten after creation.
  begin
    update public.execution_ai_incidents
      set proposal_diff='[]'::jsonb
      where id=v_incident_id;
    raise exception 'FAIL: immutable repair proposal was mutable';
  exception when others then
    if sqlerrm not like '%execution AI incident evidence and proposal are immutable%' then raise; end if;
  end;
  begin
    update public.execution_ai_incident_events set metadata='{"tampered":true}'::jsonb
      where incident_id=v_incident_id;
    raise exception 'FAIL: incident event ledger was mutable';
  exception when others then
    if sqlerrm not like '%execution AI incident events are append-only%' then raise; end if;
  end;

  begin
    delete from public.execution_ai_incident_events where incident_id=v_incident_id;
    raise exception 'FAIL: incident event ledger was deletable';
  exception when others then
    if sqlerrm not like '%execution AI incident events are append-only%' then raise; end if;
  end;
  begin
    delete from public.execution_ai_incidents where id=v_incident_id;
    raise exception 'FAIL: retained incident was deletable';
  exception when others then
    if sqlerrm not like '%execution AI incidents are retained for audit%' then raise; end if;
  end;

  if has_function_privilege('anon','public.create_execution_ai_incident(text,text,text,text,uuid,text,jsonb,jsonb,integer)','execute')
    or has_function_privilege('authenticated','public.create_execution_ai_incident(text,text,text,text,uuid,text,jsonb,jsonb,integer)','execute')
    or has_function_privilege('anon','public.resolve_execution_ai_incident(uuid,text,uuid,text,text,text)','execute')
    or has_function_privilege('authenticated','public.resolve_execution_ai_incident(uuid,text,uuid,text,text,text)','execute')
    or has_function_privilege('anon','public.apply_execution_ai_incident_repair(uuid,text,uuid,text,jsonb)','execute')
    or has_function_privilege('authenticated','public.apply_execution_ai_incident_repair(uuid,text,uuid,text,jsonb)','execute')
    or has_function_privilege('anon','public.expire_execution_ai_incidents(text)','execute')
    or has_function_privilege('authenticated','public.expire_execution_ai_incidents(text)','execute') then
    raise exception 'FAIL: browser roles must not execute incident lifecycle RPCs';
  end if;
end $$;
rollback;
