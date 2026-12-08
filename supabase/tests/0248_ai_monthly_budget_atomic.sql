-- Run against disposable local Supabase/PostgreSQL after migrations.
begin;
do $$
declare
  v_org text := 'test-ai-monthly-budget-' || replace(gen_random_uuid()::text,'-','');
  v_result record;
  v_count bigint;
  v_month_start timestamptz := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
begin
  insert into public.organizations(id,name,slug) values(v_org,'Monthly AI budget test',v_org);
  insert into public.org_ai_budgets(org_id,daily_token_limit) values(v_org,1000000);
  insert into public.ai_budget_reservations(run_id,org_id,reserved_tokens,status,created_at)
  values('monthly-seed-' || v_org,v_org,49000,'reserved',now());

  select * into v_result from public.reserve_ai_run_budget_with_attribution(
    v_org,'monthly-denied-' || v_org,2000,'workflow_node:ai_agent',50000,v_month_start,'openai','gpt-4o-mini'
  );
  if v_result.allowed is distinct from false or v_result.reason is distinct from 'monthly_plan' then
    raise exception 'monthly-over-budget reservation was not refused: %',row_to_json(v_result);
  end if;
  select count(*) into v_count from public.ai_budget_reservations where org_id=v_org and run_id='monthly-denied-' || v_org;
  if v_count <> 0 then raise exception 'monthly-denied attempt left a reservation behind'; end if;

  select * into v_result from public.reserve_ai_run_budget_with_attribution(
    v_org,'monthly-allowed-' || v_org,1000,'workflow_node:ai_agent',50000,v_month_start,'openai','gpt-4o-mini'
  );
  if v_result.allowed is distinct from true or v_result.reason is not null then
    raise exception 'reservation at the monthly cap boundary should be allowed: %',row_to_json(v_result);
  end if;

  update public.org_ai_budgets set daily_token_limit=1000 where org_id=v_org;
  select * into v_result from public.reserve_ai_run_budget_with_attribution(
    v_org,'daily-denied-' || v_org,1000,'workflow_node:ai_agent',100000,v_month_start,'openai','gpt-4o-mini'
  );
  if v_result.allowed is distinct from false or v_result.reason is distinct from 'daily_budget' then
    raise exception 'daily-over-budget reservation was not refused: %',row_to_json(v_result);
  end if;

  if has_function_privilege('anon','public.reserve_ai_run_budget_with_attribution(text,text,integer,text,bigint,timestamp with time zone,text,text)','EXECUTE')
    or has_function_privilege('authenticated','public.reserve_ai_run_budget_with_attribution(text,text,integer,text,bigint,timestamp with time zone,text,text)','EXECUTE') then
    raise exception 'browser roles must not execute the atomic monthly AI budget RPC';
  end if;
  if not has_function_privilege('service_role','public.reserve_ai_run_budget_with_attribution(text,text,integer,text,bigint,timestamp with time zone,text,text)','EXECUTE') then
    raise exception 'service_role must execute the atomic monthly AI budget RPC';
  end if;
  if has_function_privilege('service_role','public.reserve_ai_run_budget(text,text,integer)','EXECUTE') then
    raise exception 'service_role must not bypass the monthly AI budget wrapper';
  end if;
end $$;
rollback;
