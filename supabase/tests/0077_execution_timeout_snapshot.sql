-- Run against disposable local Supabase/PostgreSQL after all migrations.
begin;
do $$
declare
  v_org text := 'test-execution-timeout-' || replace(gen_random_uuid()::text,'-','');
  v_project text := 'project-' || replace(gen_random_uuid()::text,'-','');
  v_workflow text := 'workflow-' || replace(gen_random_uuid()::text,'-','');
  v_execution text := 'exec-' || replace(gen_random_uuid()::text,'-','');
  v_timeout integer;
  v_rejected boolean := false;
begin
  insert into public.organizations(id,name,slug)
  values(v_org,'Execution timeout test',v_org);
  insert into public.projects(id,name,org_id)
  values(v_project,'Execution timeout test',v_org);
  insert into public.workflows(id,name,project_id,definition)
  values(v_workflow,'Execution timeout test',v_project,'{"nodes":[],"edges":[],"variables":[]}'::jsonb);

  insert into public.executions(id,workflow_id,project_id,timeout_ms)
  values(v_execution,v_workflow,v_project,1000);
  select timeout_ms into v_timeout from public.executions where id=v_execution;
  if v_timeout <> 1000 then raise exception 'minimum configured timeout was not persisted'; end if;

  update public.executions set timeout_ms=300000 where id=v_execution;
  select timeout_ms into v_timeout from public.executions where id=v_execution;
  if v_timeout <> 300000 then raise exception 'maximum configured timeout was not persisted'; end if;

  v_rejected := false;
  begin
    update public.executions set timeout_ms=999 where id=v_execution;
  exception when check_violation then
    v_rejected := true;
  end;
  if not v_rejected then raise exception 'timeout below the supported minimum was accepted'; end if;

  v_rejected := false;
  begin
    update public.executions set timeout_ms=300001 where id=v_execution;
  exception when check_violation then
    v_rejected := true;
  end;
  if not v_rejected then raise exception 'timeout above the supported maximum was accepted'; end if;

  -- Worker recovery reads this persisted value; it must survive unrelated
  -- execution status and lease transitions.
  update public.executions
    set status='running', started_at=now(), worker_lease_id=null, worker_heartbeat_at=now()
    where id=v_execution;
  select timeout_ms into v_timeout from public.executions where id=v_execution;
  if v_timeout <> 300000 then raise exception 'execution timeout was lost during worker state transition'; end if;
end $$;
rollback;
