-- Run against disposable local Supabase/PostgreSQL after migrations.
begin;
do $$
declare
  v_org text := 'test-ai-atomic-budget-' || replace(gen_random_uuid()::text,'-','');
  v_result record;
  v_row record;
  v_rejected boolean := false;
  v_count bigint;
begin
  insert into public.organizations(id,name,slug)
  values(v_org,'Atomic AI budget test',v_org);

  select * into v_result
  from public.reserve_ai_run_budget_with_attribution(
    v_org,'atomic-attribution-success',200,'workflow_node:ai_agent','openai','gpt-4o-mini'
  );
  if v_result.allowed is distinct from true then
    raise exception 'valid AI reservation was unexpectedly denied: %',row_to_json(v_result);
  end if;

  select operation,provider,model,status into v_row
  from public.ai_budget_reservations
  where org_id=v_org and run_id='atomic-attribution-success';
  if v_row.operation <> 'workflow_node:ai_agent'
    or v_row.provider <> 'openai'
    or v_row.model <> 'gpt-4o-mini'
    or v_row.status <> 'reserved' then
    raise exception 'reservation and attribution were not persisted together: %',row_to_json(v_row);
  end if;

  update public.org_ai_budgets set daily_token_limit=1000 where org_id=v_org;
  select * into v_result
  from public.reserve_ai_run_budget_with_attribution(
    v_org,'atomic-attribution-denied',900,'workflow_node:ai_agent','openai','gpt-4o-mini'
  );
  if v_result.allowed is distinct from false then
    raise exception 'over-budget AI reservation was not denied: %',row_to_json(v_result);
  end if;
  select count(*) into v_count from public.ai_budget_reservations
  where org_id=v_org and run_id='atomic-attribution-denied';
  if v_count <> 0 then
    raise exception 'denied AI budget attempt unexpectedly created a reservation';
  end if;

  -- The legacy reserve RPC inserts before the attribution update. This
  -- exception must roll back that insert as part of the same transaction.
  begin
    perform *
    from public.reserve_ai_run_budget_with_attribution(
      v_org,'atomic-attribution-rollback',50,repeat('x',81),'openai','gpt-4o-mini'
    );
  exception when others then
    if sqlerrm not like '%invalid AI usage attribution%' then raise; end if;
    v_rejected := true;
  end;
  if not v_rejected then
    raise exception 'invalid AI attribution was accepted';
  end if;
  select count(*) into v_count from public.ai_budget_reservations
  where org_id=v_org and run_id='atomic-attribution-rollback';
  if v_count <> 0 then
    raise exception 'reservation survived an attribution failure; atomic rollback is broken';
  end if;

  if has_function_privilege('anon',
    'public.reserve_ai_run_budget_with_attribution(text,text,integer,text,bigint,timestamp with time zone,text,text)','EXECUTE')
    or has_function_privilege('authenticated',
    'public.reserve_ai_run_budget_with_attribution(text,text,integer,text,bigint,timestamp with time zone,text,text)','EXECUTE') then
    raise exception 'browser roles must not execute the atomic AI budget RPC';
  end if;
  if not has_function_privilege('service_role',
    'public.reserve_ai_run_budget_with_attribution(text,text,integer,text,bigint,timestamp with time zone,text,text)','EXECUTE') then
    raise exception 'service_role must execute the atomic monthly AI budget RPC';
  end if;
  if has_function_privilege('service_role', 'public.reserve_ai_run_budget(text,text,integer)', 'EXECUTE') then
    raise exception 'service_role must not bypass the monthly AI budget wrapper';
  end if;
end $$;
rollback;
