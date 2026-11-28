-- Run against disposable local Supabase/PostgreSQL after all migrations.
begin;
do $$
declare
  v_org text := 'test-ai-pending-settlement-' || replace(gen_random_uuid()::text,'-','');
  v_saved boolean;
  v_rejected boolean := false;
  v_row record;
  v_payload jsonb := jsonb_build_object(
    'inputTokens', 12,
    'outputTokens', 8,
    'usageReported', true,
    'providerRequestIds', jsonb_build_array('req-pending-settlement-1'),
    'pricingRegion', null,
    'pricingTier', null,
    'pricingRateType', null,
    'allowServerPricingScopeFallback', true
  );
begin
  insert into public.organizations(id,name,slug)
  values(v_org,'AI pending settlement test',v_org);

  insert into public.ai_budget_reservations(run_id,org_id,reserved_tokens,status,operation,provider,model)
  values('pending-success-'||v_org,v_org,500,'reserved','ai_operation','openai','gpt-4o-mini');

  v_saved := public.record_ai_run_pending_settlement(
    v_org,'pending-success-'||v_org,'completed',20,v_payload
  );
  if v_saved is distinct from true then
    raise exception 'pending AI usage snapshot was not persisted';
  end if;

  select pending_status,pending_actual_tokens,pending_usage,pending_settlement_at
    into v_row from public.ai_budget_reservations
    where org_id=v_org and run_id='pending-success-'||v_org;
  if v_row.pending_status <> 'completed'
    or v_row.pending_actual_tokens <> 20
    or v_row.pending_usage <> v_payload
    or v_row.pending_settlement_at is null then
    raise exception 'pending AI usage snapshot was not stored exactly: %',row_to_json(v_row);
  end if;
  select reconciliation_checked_at into v_row
    from public.ai_budget_reservations
    where org_id=v_org and run_id='pending-success-'||v_org;
  if v_row.reconciliation_checked_at is null
    or v_row.reconciliation_checked_at > now() - interval '1 minute' then
    raise exception 'new reservations must start eligible for fair reconciliation scanning';
  end if;
  update public.ai_budget_reservations
    set reconciliation_checked_at=now()
    where org_id=v_org and run_id='pending-success-'||v_org;
  if exists (
    select 1 from public.ai_budget_reservations
    where org_id=v_org and run_id='pending-success-'||v_org
      and reconciliation_checked_at < now() - interval '1 minute'
  ) then
    raise exception 'attempted reservation remained immediately eligible and could starve later rows';
  end if;

  v_saved := public.record_ai_run_pending_settlement(
    v_org,'pending-success-'||v_org,'completed',20,v_payload
  );
  if v_saved is distinct from true then
    raise exception 'identical pending settlement retry must be idempotent';
  end if;

  v_saved := public.record_ai_run_pending_settlement(
    v_org,'pending-success-'||v_org,'completed',21,v_payload
  );
  if v_saved is distinct from false then
    raise exception 'conflicting settlement evidence must not overwrite the original usage snapshot';
  end if;
  select pending_actual_tokens into v_row from public.ai_budget_reservations
    where org_id=v_org and run_id='pending-success-'||v_org;
  if v_row.pending_actual_tokens <> 20 then
    raise exception 'conflicting retry overwrote the immutable pending token count';
  end if;

  insert into public.ai_budget_reservations(run_id,org_id,reserved_tokens,status,operation,provider,model)
  values('pending-unreported-'||v_org,v_org,300,'reserved','ai_operation','openai','gpt-4o-mini');
  v_saved := public.record_ai_run_pending_settlement(
    v_org,'pending-unreported-'||v_org,'completed',5,
    v_payload || jsonb_build_object('usageReported',false)
  );
  if v_saved is distinct from true then
    raise exception 'unreported provider usage snapshot was not persisted';
  end if;
  select pending_actual_tokens into v_row
    from public.ai_budget_reservations
    where org_id=v_org and run_id='pending-unreported-'||v_org;
  if v_row.pending_actual_tokens <> 300 then
    raise exception 'missing provider usage incorrectly released part of the reservation';
  end if;

  insert into public.ai_budget_reservations(run_id,org_id,reserved_tokens,status,operation,provider,model)
  values('pending-invalid-payload-'||v_org,v_org,300,'reserved','ai_operation','openai','gpt-4o-mini');

  begin
    perform public.record_ai_run_pending_settlement(
      v_org,'pending-invalid-payload-'||v_org,'completed',20,
      v_payload || jsonb_build_object('prompt','must never be persisted')
    );
  exception when others then
    if sqlerrm not like '%non-allowlisted field%' then raise; end if;
    v_rejected := true;
  end;
  if not v_rejected then raise exception 'unapproved prompt field was accepted into the pending settlement snapshot'; end if;
  select pending_status,pending_usage into v_row
    from public.ai_budget_reservations
    where org_id=v_org and run_id='pending-invalid-payload-'||v_org;
  if v_row.pending_status is not null or v_row.pending_usage is not null then
    raise exception 'unapproved usage metadata was persisted despite validation failure';
  end if;

  v_rejected := false;
  begin
    perform public.record_ai_run_pending_settlement(
      v_org,'pending-invalid-payload-'||v_org,'completed',20,
      v_payload || jsonb_build_object('providerRequestIds',jsonb_build_array(repeat('x',201)))
    );
  exception when others then
    if sqlerrm not like '%provider request IDs are invalid%' then raise; end if;
    v_rejected := true;
  end;
  if not v_rejected then raise exception 'overlong provider request ID was accepted'; end if;

  v_rejected := false;
  begin
    perform public.record_ai_run_pending_settlement(
      v_org,'pending-invalid-payload-'||v_org,null,20,v_payload
    );
  exception when others then
    if sqlerrm not like '%invalid pending AI settlement status%' then raise; end if;
    v_rejected := true;
  end;
  if not v_rejected then raise exception 'null pending settlement status was accepted'; end if;

  insert into public.ai_budget_reservations(run_id,org_id,reserved_tokens,status,operation,provider,model)
  values('pending-unknown-'||v_org,v_org,400,'reserved','ai_operation','anthropic','claude-sonnet-5-5');
  v_saved := public.record_ai_run_pending_settlement(
    v_org,'pending-unknown-'||v_org,'failed',1,
    jsonb_build_object('usageReported',false,'providerRequestIds',jsonb_build_array(),'allowServerPricingScopeFallback',true)
  );
  if v_saved is distinct from true then
    raise exception 'unknown provider outcome snapshot was not retained';
  end if;
  select status,pending_status,pending_actual_tokens,actual_tokens
    into v_row from public.ai_budget_reservations
    where org_id=v_org and run_id='pending-unknown-'||v_org;
  if v_row.status <> 'reserved' or v_row.pending_status <> 'failed'
    or v_row.pending_actual_tokens <> 400 or v_row.actual_tokens is not null then
    raise exception 'recording an unknown outcome must not finalize or release the token reservation';
  end if;

  if has_function_privilege('anon',
    'public.record_ai_run_pending_settlement(text,text,text,integer,jsonb)','EXECUTE')
    or has_function_privilege('authenticated',
    'public.record_ai_run_pending_settlement(text,text,text,integer,jsonb)','EXECUTE') then
    raise exception 'browser roles must not execute the pending AI settlement RPC';
  end if;
  if not has_function_privilege('service_role',
    'public.record_ai_run_pending_settlement(text,text,text,integer,jsonb)','EXECUTE') then
    raise exception 'service_role must execute the pending AI settlement RPC';
  end if;
end $$;
rollback;
