-- v9: fix webhook idempotency reservation ordering and make execution checkpoints atomic.

alter table if exists webhook_deliveries drop constraint if exists webhook_deliveries_execution_id_fkey;
alter table if exists webhook_deliveries alter column execution_id drop not null;

drop function if exists public.reserve_webhook_delivery(text, text, text);
create or replace function public.reserve_webhook_delivery(p_webhook_id text,p_idempotency_key text,p_execution_id text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare existing webhook_deliveries%rowtype;
begin
  p_idempotency_key:=trim(p_idempotency_key);
  if length(p_idempotency_key)=0 or length(p_idempotency_key)>200 then raise exception 'invalid idempotency key'; end if;
  if not exists(select 1 from webhooks where id=p_webhook_id and is_active=true) then raise exception 'webhook not found'; end if;
  select * into existing from webhook_deliveries where webhook_id=p_webhook_id and idempotency_key=p_idempotency_key for update;
  if found then
    if existing.execution_id is not null and existing.status in ('pending','queued') then
      return jsonb_build_object('reserved',false,'execution_id',existing.execution_id,'status',existing.status);
    end if;
    if existing.status='pending' and existing.execution_id is null then
      return jsonb_build_object('reserved',false,'execution_id',null,'status','pending');
    end if;
    update webhook_deliveries set execution_id=null,status='pending',updated_at=now() where webhook_id=p_webhook_id and idempotency_key=p_idempotency_key;
    return jsonb_build_object('reserved',true,'execution_id',p_execution_id,'status','pending');
  end if;
  insert into webhook_deliveries(webhook_id,idempotency_key,execution_id,status) values(p_webhook_id,p_idempotency_key,null,'pending');
  return jsonb_build_object('reserved',true,'execution_id',p_execution_id,'status','pending');
end;$$;

create or replace function public.attach_webhook_delivery(p_webhook_id text,p_idempotency_key text,p_execution_id text) returns boolean
language plpgsql security definer set search_path=public as $$
declare affected integer; begin
  update webhook_deliveries set execution_id=p_execution_id,status='pending',updated_at=now()
  where webhook_id=p_webhook_id and idempotency_key=trim(p_idempotency_key) and status='pending' and execution_id is null;
  get diagnostics affected=row_count; return affected=1; end;$$;

revoke all on function public.reserve_webhook_delivery(text,text,text) from public,anon,authenticated; grant execute on function public.reserve_webhook_delivery(text,text,text) to service_role;
revoke all on function public.attach_webhook_delivery(text,text,text) from public,anon,authenticated; grant execute on function public.attach_webhook_delivery(text,text,text) to service_role;

create or replace function public.checkpoint_node_success(p_execution_id text,p_node_execution_id text,p_worker_id uuid,p_output jsonb,p_context jsonb,p_duration_ms integer) returns boolean
language plpgsql security definer set search_path=public as $$
declare affected integer; begin
  if not exists(select 1 from executions where id=p_execution_id and status='running' and worker_lease_id=p_worker_id) then return false; end if;
  update node_executions set status='success',output=coalesce(p_output,'{}'::jsonb),finished_at=now(),duration_ms=p_duration_ms
  where id=p_node_execution_id and execution_id=p_execution_id and status='running' and worker_lease_id=p_worker_id;
  get diagnostics affected=row_count; if affected<>1 then return false; end if;
  update executions set context=coalesce(p_context,'{}'::jsonb),status='running',updated_at=now() where id=p_execution_id and status='running' and worker_lease_id=p_worker_id;
  get diagnostics affected=row_count; return affected=1; end;$$;

create or replace function public.fail_node_and_execution(p_execution_id text,p_node_execution_id text,p_worker_id uuid,p_node_error jsonb,p_output jsonb,p_duration_ms integer,p_execution_error jsonb) returns boolean
language plpgsql security definer set search_path=public as $$
declare affected integer; begin
  update node_executions set status='error',output=coalesce(p_output,'{}'::jsonb),error=p_node_error,finished_at=now(),duration_ms=p_duration_ms
  where id=p_node_execution_id and execution_id=p_execution_id and status='running' and worker_lease_id=p_worker_id;
  get diagnostics affected=row_count; if affected<>1 then return false; end if;
  update executions set status='failed',error=p_execution_error,finished_at=now(),duration_ms=p_duration_ms,current_node_id=(select node_id from node_executions where id=p_node_execution_id)
  where id=p_execution_id and status='running' and worker_lease_id=p_worker_id;
  get diagnostics affected=row_count; return affected=1; end;$$;

revoke all on function public.checkpoint_node_success(text,text,uuid,jsonb,jsonb,integer) from public,anon,authenticated; grant execute on function public.checkpoint_node_success(text,text,uuid,jsonb,jsonb,integer) to service_role;
revoke all on function public.fail_node_and_execution(text,text,uuid,jsonb,jsonb,integer,jsonb) from public,anon,authenticated; grant execute on function public.fail_node_and_execution(text,text,uuid,jsonb,jsonb,integer,jsonb) to service_role;
