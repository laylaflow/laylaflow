-- Bind each external write to the exact node-execution attempt so operator
-- reconciliation can update only that attempt, including one loop iteration.
alter table public.external_write_ledger
  add column if not exists node_execution_id text;

create index if not exists external_write_ledger_node_execution_idx
  on public.external_write_ledger(node_execution_id)
  where node_execution_id is not null;

create or replace function public.claim_external_write(
  p_execution_id text, p_node_id text, p_write_key text, p_org_id text,
  p_operation text, p_node_execution_id text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  existing public.external_write_ledger%rowtype;
  inserted_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  if p_node_execution_id is null or btrim(p_node_execution_id) = '' then
    raise exception 'node execution ID required';
  end if;

  delete from public.external_write_ledger
  where id in (select id from public.external_write_ledger where created_at < now() - interval '30 days' limit 50);

  insert into public.external_write_ledger (execution_id,node_id,node_execution_id,write_key,org_id,operation)
  values (p_execution_id,p_node_id,p_node_execution_id,p_write_key,p_org_id,p_operation)
  on conflict (execution_id,node_id,write_key) do nothing
  returning id into inserted_id;

  if inserted_id is not null then return jsonb_build_object('state','claimed'); end if;

  select * into existing from public.external_write_ledger
  where execution_id=p_execution_id and node_id=p_node_id and write_key=p_write_key
  for update;

  if existing.node_execution_id is null then
    update public.external_write_ledger set node_execution_id=p_node_execution_id where id=existing.id;
  elsif existing.node_execution_id <> p_node_execution_id then
    raise exception 'external write node execution identity conflict';
  end if;

  if existing.status='failed' then
    update public.external_write_ledger set status='in_flight',error_code=null,updated_at=now() where id=existing.id;
    return jsonb_build_object('state','claimed');
  end if;
  if existing.status='done' then return jsonb_build_object('state','done','result',existing.result); end if;
  return jsonb_build_object('state','in_flight');
end;
$$;

-- Keep the old service-role overload for existing internal maintenance scripts.
create or replace function public.claim_external_write(
  p_execution_id text, p_node_id text, p_write_key text, p_org_id text, p_operation text
) returns jsonb
language sql security definer set search_path = public as $$
  select public.claim_external_write(p_execution_id,p_node_id,p_write_key,p_org_id,p_operation,'legacy-unlinked');
$$;

create or replace function public.record_provider_action_reconciliation(
  p_execution_id text,p_node_execution_id text,p_org_id text,p_actor_id uuid,
  p_decision text,p_provider_reference text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  execution_row public.executions%rowtype;
  node_row public.node_executions%rowtype;
  final_exists boolean;
  safe_reference text;
  ledger_rows_updated integer := 0;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  if p_actor_id is null then return jsonb_build_object('error','actor_required'); end if;
  if p_decision is null or p_decision not in ('confirmed_succeeded','confirmed_not_performed','still_unknown') then
    return jsonb_build_object('error','invalid_decision');
  end if;
  if p_provider_reference is not null and char_length(p_provider_reference)>200 then
    return jsonb_build_object('error','provider_reference_too_long');
  end if;

  select e.* into execution_row
  from public.executions e join public.projects p on p.id=e.project_id
  where e.id::text=p_execution_id and p.org_id::text=p_org_id
  for update of e;
  if not found then return jsonb_build_object('error','execution_not_found'); end if;
  if execution_row.status<>'failed' then return jsonb_build_object('error','execution_not_failed'); end if;

  select * into node_row from public.node_executions
  where id::text=p_node_execution_id and execution_id::text=p_execution_id
  for update;
  if not found then return jsonb_build_object('error','node_execution_not_found'); end if;
  if node_row.status not in ('error','timeout')
     or coalesce(node_row.error->>'code','') not in ('PROVIDER_OUTCOME_UNKNOWN','EXECUTION_OUTCOME_UNKNOWN','WORKER_CRASH_DURING_NODE') then
    return jsonb_build_object('error','node_outcome_not_ambiguous');
  end if;

  select exists(select 1 from public.provider_action_reconciliation_events
    where node_execution_id=p_node_execution_id
      and decision in ('confirmed_succeeded','confirmed_not_performed')) into final_exists;
  if final_exists then return jsonb_build_object('error','already_reconciled'); end if;

  safe_reference:=nullif(btrim(p_provider_reference),'');
  insert into public.provider_action_reconciliation_events(
    execution_id,node_execution_id,org_id,actor_id,decision,provider_reference
  ) values (p_execution_id,p_node_execution_id,p_org_id,p_actor_id,p_decision,safe_reference);

  if p_decision='confirmed_succeeded' then
    update public.external_write_ledger
      set status='done',result=null,error_code='OPERATOR_CONFIRMED_SUCCEEDED',updated_at=now()
      where execution_id=p_execution_id and node_execution_id=p_node_execution_id and status='in_flight';
    get diagnostics ledger_rows_updated=row_count;
  elsif p_decision='confirmed_not_performed' then
    update public.external_write_ledger
      set status='failed',result=null,error_code='OPERATOR_CONFIRMED_NOT_PERFORMED',updated_at=now()
      where execution_id=p_execution_id and node_execution_id=p_node_execution_id and status='in_flight';
    get diagnostics ledger_rows_updated=row_count;
  end if;

  return jsonb_build_object(
    'execution_id',p_execution_id,'node_execution_id',p_node_execution_id,
    'decision',p_decision,'terminal',p_decision in ('confirmed_succeeded','confirmed_not_performed'),
    'ledger_rows_updated',ledger_rows_updated,'automatic_resume',false
  );
exception when unique_violation then
  return jsonb_build_object('error','already_reconciled');
end;
$$;

revoke all on function public.claim_external_write(text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.claim_external_write(text,text,text,text,text,text) to service_role;
revoke all on function public.claim_external_write(text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.claim_external_write(text,text,text,text,text) to service_role;
revoke all on function public.record_provider_action_reconciliation(text,text,text,uuid,text,text) from public,anon,authenticated;
grant execute on function public.record_provider_action_reconciliation(text,text,text,uuid,text,text) to service_role;
