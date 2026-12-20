-- Reconciliation is a durable execution checkpoint, not only an audit event.
-- A confirmed success is carried into later resumes and blocked from replay ranges
-- that would execute it again. A confirmed non-performance becomes a definitive
-- failure so a resume may explicitly retry that node.
drop function if exists public.record_provider_action_reconciliation(text,text,text,uuid,text,text);

create function public.record_provider_action_reconciliation(
  p_execution_id text,p_node_execution_id text,p_org_id text,p_actor_id uuid,
  p_decision text,p_provider_reference text,p_error_code text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  execution_row public.executions%rowtype;
  node_row public.node_executions%rowtype;
  final_exists boolean;
  safe_reference text;
  ledger_count integer := 0;
  ledger_status text;
  ledger_rows_updated integer := 0;
  now_at timestamptz := clock_timestamp();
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
     or p_error_code is null
     or p_error_code not in ('PROVIDER_OUTCOME_UNKNOWN','EXECUTION_OUTCOME_UNKNOWN','WORKER_CRASH_DURING_NODE')
     or (jsonb_typeof(node_row.error)='object' and coalesce(node_row.error->>'code','') <> p_error_code) then
    return jsonb_build_object('error','node_outcome_not_ambiguous');
  end if;

  select exists(select 1 from public.provider_action_reconciliation_events
    where node_execution_id=p_node_execution_id
      and decision in ('confirmed_succeeded','confirmed_not_performed')) into final_exists;
  if final_exists then return jsonb_build_object('error','already_reconciled'); end if;

  create index if not exists idx_provider_action_reconciliation_execution_decision
  on public.provider_action_reconciliation_events(execution_id, decision, node_execution_id);

-- A node may emit several independent writes (for example, a loop). One
  -- provider reference cannot safely reconcile multiple ledger claims at once.
  select count(*) into ledger_count
  from public.external_write_ledger
  where execution_id=p_execution_id and node_execution_id=p_node_execution_id;
  if ledger_count > 1 then return jsonb_build_object('error','multiple_external_writes'); end if;
  if ledger_count = 1 then
    select status into ledger_status
    from public.external_write_ledger
    where execution_id=p_execution_id and node_execution_id=p_node_execution_id
    for update;
    if p_decision='confirmed_not_performed' and ledger_status='done' then
      return jsonb_build_object('error','ledger_already_done');
    end if;
  end if;

  safe_reference:=nullif(btrim(p_provider_reference),'');
  insert into public.provider_action_reconciliation_events(
    execution_id,node_execution_id,org_id,actor_id,decision,provider_reference
  ) values (p_execution_id,p_node_execution_id,p_org_id,p_actor_id,p_decision,safe_reference);

  if p_decision='confirmed_succeeded' then
    if ledger_count = 1 and ledger_status <> 'done' then
      update public.external_write_ledger
        set status='done',
            result=coalesce(result,jsonb_build_object('externalWriteReconciled',true)),
            error_code='OPERATOR_CONFIRMED_SUCCEEDED',
            updated_at=now_at
        where execution_id=p_execution_id and node_execution_id=p_node_execution_id;
      get diagnostics ledger_rows_updated=row_count;
    elsif ledger_count = 1 then
      ledger_rows_updated := 1;
    end if;

    update public.node_executions
      set status='success',
          output=coalesce(nullif(node_row.output,'{}'::jsonb),
            jsonb_build_object('externalWriteReconciliation',jsonb_build_object(
              'decision','confirmed_succeeded','providerOutputUnavailable',true
            ))),
          error=null,
          finished_at=now_at,
          duration_ms=greatest(0,(extract(epoch from (now_at-coalesce(node_row.started_at,now_at)))*1000)::bigint)
      where id=node_row.id;
  elsif p_decision='confirmed_not_performed' then
    if ledger_count = 1 then
      update public.external_write_ledger
        set status='failed',result=null,error_code='OPERATOR_CONFIRMED_NOT_PERFORMED',updated_at=now_at
        where execution_id=p_execution_id and node_execution_id=p_node_execution_id;
      get diagnostics ledger_rows_updated=row_count;
    end if;

    update public.node_executions
      set status='error',
          output='{}'::jsonb,
          error=jsonb_build_object(
            'message','An administrator verified that the provider did not perform this action. Review the workflow before explicitly resuming.',
            'code','OPERATOR_CONFIRMED_NOT_PERFORMED',
            'retryable',false
          ),
          finished_at=now_at
      where id=node_row.id;
  end if;

  return jsonb_build_object(
    'execution_id',p_execution_id,
    'node_execution_id',p_node_execution_id,
    'decision',p_decision,
    'terminal',p_decision in ('confirmed_succeeded','confirmed_not_performed'),
    'ledger_rows_updated',ledger_rows_updated,
    'node_checkpoint_updated',p_decision in ('confirmed_succeeded','confirmed_not_performed'),
    'automatic_resume',false
  );
exception when unique_violation then
  return jsonb_build_object('error','already_reconciled');
end;
$$;

revoke all on function public.record_provider_action_reconciliation(text,text,text,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.record_provider_action_reconciliation(text,text,text,uuid,text,text,text) to service_role;
