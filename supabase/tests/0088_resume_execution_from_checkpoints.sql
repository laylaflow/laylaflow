-- Run against disposable local Supabase/PostgreSQL after all migrations.
begin;
do $$
declare
  v_org text := 'test-resume-' || replace(gen_random_uuid()::text,'-','');
  v_project text := 'project-' || replace(gen_random_uuid()::text,'-','');
  v_workflow text := 'workflow-' || replace(gen_random_uuid()::text,'-','');
  v_source text := 'exec-' || replace(gen_random_uuid()::text,'-','');
  v_new text := 'exec-' || replace(gen_random_uuid()::text,'-','');
  v_again text := 'exec-' || replace(gen_random_uuid()::text,'-','');
  v_done text := 'exec-' || replace(gen_random_uuid()::text,'-','');
  v_def jsonb := '{"nodes":[],"edges":[],"variables":[]}'::jsonb;
  v_result text; v_count integer; v_rejected boolean;
  v_row public.executions%rowtype;
begin
  insert into public.organizations(id,name,slug) values(v_org,'Resume test',v_org);
  insert into public.projects(id,name,org_id) values(v_project,'Resume test',v_org);
  insert into public.workflows(id,name,project_id,definition) values(v_workflow,'Resume test',v_project,v_def);

  insert into public.executions(id,workflow_id,project_id,status,trigger_data,context,timeout_ms,workflow_definition)
  values(v_source,v_workflow,v_project,'failed','{"a":1}'::jsonb,'{"triggerData":{"a":1},"n1":{"v":1}}'::jsonb,45000,v_def);
  insert into public.node_executions(id,execution_id,node_id,node_type,status,output,error) values
    ('ne-'||v_source||'-1',v_source,'n1','formula','success','{"v":1}','null'),
    ('ne-'||v_source||'-2',v_source,'n2','condition','skipped','{}','{"code":"UPSTREAM_NODE_SKIPPED"}'),
    ('ne-'||v_source||'-3',v_source,'n3','slack_message','error','{}','{"message":"boom"}');

  v_result := public.resume_execution_from_checkpoints(v_source, v_new, v_def, 3, null, 'k1');
  if v_result <> v_new then raise exception 'new execution id was not returned'; end if;
  select * into v_row from public.executions where id = v_new;
  if v_row.status <> 'pending' or v_row.replay_of <> v_source or v_row.retry_request_key <> 'k1' or v_row.timeout_ms <> 45000
     or v_row.workflow_version <> 3 or v_row.trigger_data <> '{"a":1}'::jsonb or v_row.context <> '{"triggerData":{"a":1},"n1":{"v":1}}'::jsonb then
    raise exception 'new execution did not carry the source run state';
  end if;
  select count(*) into v_count from public.node_executions where execution_id = v_new;
  if v_count <> 2 then raise exception 'expected 2 checkpoints, got %', v_count; end if;
  if exists (select 1 from public.node_executions where execution_id = v_new and node_id = 'n3') then raise exception 'failed step must not be copied'; end if;
  if (select output from public.node_executions where execution_id = v_new and node_id = 'n1') <> '{"v":1}'::jsonb then raise exception 'checkpoint output not copied'; end if;
  select count(*) into v_count from public.node_executions where execution_id = v_source;
  if v_count <> 3 then raise exception 'source run must be untouched'; end if;
  if (select status from public.executions where id = v_source) <> 'failed' then raise exception 'source status changed'; end if;

  -- Same key returns the first resumed run and creates nothing.
  v_result := public.resume_execution_from_checkpoints(v_source, v_again, v_def, 3, null, 'k1');
  if v_result <> v_new then raise exception 'idempotent key did not return the first run'; end if;
  if exists (select 1 from public.executions where id = v_again) then raise exception 'idempotent call created a second run'; end if;

  -- A different key is a deliberate second attempt.
  v_result := public.resume_execution_from_checkpoints(v_source, v_again, v_def, 3, null, 'k2');
  if v_result <> v_again then raise exception 'second key should create a new run'; end if;

  -- Only failed runs can be resumed.
  insert into public.executions(id,workflow_id,project_id,status,workflow_definition) values(v_done,v_workflow,v_project,'completed',v_def);
  v_rejected := false;
  begin
    perform public.resume_execution_from_checkpoints(v_done, 'exec-' || replace(gen_random_uuid()::text,'-',''), v_def, 1, null, 'k3');
  exception when others then v_rejected := sqlerrm = 'RESUME_SOURCE_NOT_FAILED'; end;
  if not v_rejected then raise exception 'completed run was resumable'; end if;

  v_rejected := false;
  begin
    perform public.resume_execution_from_checkpoints('exec-missing', 'exec-' || replace(gen_random_uuid()::text,'-',''), v_def, 1, null, 'k4');
  exception when others then v_rejected := sqlerrm = 'RESUME_SOURCE_NOT_FOUND'; end;
  if not v_rejected then raise exception 'missing run was resumable'; end if;

  v_rejected := false;
  begin
    perform public.resume_execution_from_checkpoints(v_source, 'exec-' || replace(gen_random_uuid()::text,'-',''), v_def, 1, null, '');
  exception when others then v_rejected := sqlerrm = 'RESUME_KEY_INVALID'; end;
  if not v_rejected then raise exception 'empty key accepted'; end if;

  if has_function_privilege('anon', 'public.resume_execution_from_checkpoints(text,text,jsonb,integer,uuid,text)', 'execute')
     or has_function_privilege('authenticated', 'public.resume_execution_from_checkpoints(text,text,jsonb,integer,uuid,text)', 'execute') then
    raise exception 'client roles must not execute the resume function';
  end if;
end $$;
rollback;
