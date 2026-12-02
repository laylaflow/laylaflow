-- External callback wait state: tenant-scoped, service-role-only, single-use and lease-fenced.
do $$
begin
  if to_regclass('public.external_callback_waits') is null then raise exception 'FAIL: external callback wait table missing'; end if;
  if not (select relrowsecurity from pg_class where oid = 'public.external_callback_waits'::regclass) then raise exception 'FAIL: RLS must be enabled'; end if;
  if has_table_privilege('anon','public.external_callback_waits','select') or has_table_privilege('authenticated','public.external_callback_waits','select') then raise exception 'FAIL: browser roles must not read callback tokens or payloads'; end if;
  if not has_function_privilege('service_role','public.pause_execution_for_external_callback(text,text,text,text,jsonb,text,uuid,text,timestamptz)','execute')
    or not has_function_privilege('service_role','public.receive_external_callback(text,jsonb)','execute')
    or not has_function_privilege('service_role','public.checkpoint_external_callback(text,text,text,uuid,text,jsonb,jsonb)','execute')
    or not has_function_privilege('service_role','public.fail_external_callback_wait(text,jsonb)','execute')
    or not has_function_privilege('service_role','public.expire_external_callback_waits(integer)','execute') then
    raise exception 'FAIL: service_role callback RPC grants are incomplete';
  end if;
  if has_function_privilege('authenticated','public.receive_external_callback(text,jsonb)','execute') then raise exception 'FAIL: authenticated must not execute callback RPC'; end if;
end $$;

insert into public.organizations (id,name,slug) values ('ec-org','External Callback Org','ec-org-slug');
insert into public.projects (id,name,org_id) values ('ec-proj','External Callback Project','ec-org');
insert into public.workflows (id,name,project_id) values ('ec-wf','External Callback Workflow','ec-proj');
insert into public.executions (id,workflow_id,project_id,status,current_node_id,worker_lease_id,worker_heartbeat_at,context)
values ('ec-run','ec-wf','ec-proj','running','async-node','11111111-1111-1111-1111-111111111111',now(),'{"triggerData":{"keep":true},"__laylaflow_secret":"preserved"}');
insert into public.node_executions (id,execution_id,node_id,node_type,status,input,output,started_at,retry_count,max_retries,worker_lease_id)
values ('ec-ne','ec-run','async-node','http_request','running','{}','{}',now(),0,0,'11111111-1111-1111-1111-111111111111');

do $$
declare v jsonb; ok boolean;
begin
  perform set_config('request.jwt.claim.role','service_role',true);
  select public.pause_execution_for_external_callback(
    'ec-run','ec-ne','async-node','http_request','{"asyncCallback":true}','ec-org',
    '11111111-1111-1111-1111-111111111111',
    repeat('a',64),now()+interval '10 minutes'
  ) into v;
  if v->>'wait' is null then raise exception 'FAIL: current leased async node must pause'; end if;
  if (select status from public.executions where id='ec-run') <> 'waiting'
     or (select wait_kind from public.executions where id='ec-run') <> 'external_callback'
     or (select resume_token from public.executions where id='ec-run') <> repeat('a',64)
     or (select worker_lease_id from public.executions where id='ec-run') is not null
     or (select status from public.node_executions where id='ec-ne') <> 'waiting' then
    raise exception 'FAIL: pause must persist external callback wait and release the lease';
  end if;

  select public.receive_external_callback(repeat('a',64),'{"jobId":"job-123","result":"ready"}'::jsonb) into v;
  if v->>'execution' is null then raise exception 'FAIL: one valid callback must be accepted'; end if;
  if (select status from public.executions where id='ec-run') <> 'pending'
     or (select wait_kind from public.executions where id='ec-run') <> 'external_callback'
     or (select status from public.external_callback_waits where execution_id='ec-run') <> 'received' then
    raise exception 'FAIL: accepted callback must queue the execution but retain checkpoint state';
  end if;
  select public.receive_external_callback(repeat('a',64),'{"jobId":"replay"}'::jsonb) into v;
  if v->>'error' <> 'callback_already_used' then raise exception 'FAIL: callback must be single-use'; end if;

  update public.executions set status='running',worker_lease_id='22222222-2222-2222-2222-222222222222',worker_heartbeat_at=now()
    where id='ec-run';
  select public.checkpoint_external_callback(
    'ec-run','ec-ne','async-node','22222222-2222-2222-2222-222222222222',repeat('a',64),
    '{"callback":{"jobId":"job-123","result":"ready"}}'::jsonb,
    '{"triggerData":{"keep":true},"async-node":{"callback":{"jobId":"job-123","result":"ready"}},"__laylaflow_secret":"preserved"}'::jsonb
  ) into ok;
  if ok is distinct from true then raise exception 'FAIL: callback checkpoint must commit under the new worker lease'; end if;
  if (select status from public.node_executions where id='ec-ne') <> 'success'
     or (select status from public.executions where id='ec-run') <> 'running'
     or (select wait_kind from public.executions where id='ec-run') is not null
     or (select resume_token from public.executions where id='ec-run') is not null
     or (select context->'async-node'->'callback'->>'jobId' from public.executions where id='ec-run') <> 'job-123'
     or (select context->'triggerData'->>'keep' from public.executions where id='ec-run') <> 'true'
     or (select context->>'__laylaflow_secret' from public.executions where id='ec-run') <> 'preserved'
     or (select status from public.external_callback_waits where execution_id='ec-run') <> 'completed' then
    raise exception 'FAIL: callback checkpoint must complete the node and preserve protected context';
  end if;
end $$;

insert into public.executions (id,workflow_id,project_id,status,current_node_id,worker_lease_id,worker_heartbeat_at)
values ('ec-expire','ec-wf','ec-proj','running','async-expire','33333333-3333-3333-3333-333333333333',now());
insert into public.node_executions (id,execution_id,node_id,node_type,status,input,output,started_at,retry_count,max_retries,worker_lease_id)
values ('ec-ne-expire','ec-expire','async-expire','http_request','running','{}','{}',now(),0,0,'33333333-3333-3333-3333-333333333333');

do $$
declare v jsonb;
begin
  perform set_config('request.jwt.claim.role','service_role',true);
  select public.pause_execution_for_external_callback(
    'ec-expire','ec-ne-expire','async-expire','http_request','{}','ec-org',
    '33333333-3333-3333-3333-333333333333',
    repeat('b',64),now()+interval '10 minutes'
  ) into v;
  update public.external_callback_waits set expires_at=now()-interval '1 second' where execution_id='ec-expire';
  select public.expire_external_callback_waits(25) into v;
  if not exists (select 1 from jsonb_array_elements(v) x where x->>'id'='ec-expire')
     or (select status from public.executions where id='ec-expire') <> 'timeout'
     or (select status from public.external_callback_waits where execution_id='ec-expire') <> 'expired' then
    raise exception 'FAIL: expired callback must timeout and clear its wait';
  end if;
end $$;

delete from public.node_executions where execution_id in ('ec-run','ec-expire');
delete from public.executions where id in ('ec-run','ec-expire');
delete from public.workflows where id='ec-wf';
delete from public.projects where id='ec-proj';
delete from public.organizations where id='ec-org';
do $$ begin raise notice 'PASS: external callback wait schema, service-role grants, lease-fenced pause, single-use receipt, worker checkpoint, protected context and timeout'; end $$;
