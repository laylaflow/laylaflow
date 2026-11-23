-- Run against disposable local Supabase/PostgreSQL after all migrations.
begin;
do $$
declare
  v_org text := 'test-ai-monthly-atomic-' || replace(gen_random_uuid()::text,'-','');
  v_month_start timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
  v_result record;
  v_count bigint;
begin
  insert into public.organizations(id,name,slug)
  values(v_org,'Atomic monthly AI budget test',v_org);

  select * into v_result
  from public.reserve_ai_run_budget_with_monthly_cap(
    v_org,'monthly-first-60',60,'ai_operation','openai','gpt-4o-mini',100,v_month_start
  );
  if v_result.allowed is distinct from true or v_result.monthly_limit_reached is distinct from false then
    raise exception 'first monthly reservation should be allowed: %',row_to_json(v_result);
  end if;

  -- A second request that would exceed the cap must be denied by the same
  -- database transaction that would otherwise create its reservation.
  select * into v_result
  from public.reserve_ai_run_budget_with_monthly_cap(
    v_org,'monthly-over-cap-50',50,'ai_operation','openai','gpt-4o-mini',100,v_month_start
  );
  if v_result.allowed is distinct from false or v_result.monthly_limit_reached is distinct from true
    or v_result.used_tokens <> 60 or v_result.remaining_tokens <> 40 then
    raise exception 'monthly cap did not deny the over-limit reservation: %',row_to_json(v_result);
  end if;
  select count(*) into v_count from public.ai_budget_reservations
    where org_id=v_org and run_id='monthly-over-cap-50';
  if v_count <> 0 then
    raise exception 'monthly-denied request unexpectedly created a reservation';
  end if;

  -- Completed runs count actual usage, not their original reservation.
  if not public.finalize_ai_run_budget(v_org,'monthly-first-60',40,'completed') then
    raise exception 'could not settle the first monthly test reservation';
  end if;
  select * into v_result
  from public.reserve_ai_run_budget_with_monthly_cap(
    v_org,'monthly-exact-cap-60',60,'ai_operation','openai','gpt-4o-mini',100,v_month_start
  );
  if v_result.allowed is distinct from true or v_result.monthly_limit_reached is distinct from false then
    raise exception 'request exactly reaching the monthly cap should be allowed: %',row_to_json(v_result);
  end if;

  select * into v_result
  from public.reserve_ai_run_budget_with_monthly_cap(
    v_org,'monthly-one-over',1,'ai_operation','openai','gpt-4o-mini',100,v_month_start
  );
  if v_result.allowed is distinct from false or v_result.monthly_limit_reached is distinct from true then
    raise exception 'request one token over the monthly cap was not denied: %',row_to_json(v_result);
  end if;

  if has_function_privilege('anon',
    'public.reserve_ai_run_budget_with_monthly_cap(text,text,integer,text,text,text,bigint,timestamptz)','EXECUTE')
    or has_function_privilege('authenticated',
    'public.reserve_ai_run_budget_with_monthly_cap(text,text,integer,text,text,text,bigint,timestamptz)','EXECUTE') then
    raise exception 'browser roles must not execute the monthly AI budget RPC';
  end if;
  if not has_function_privilege('service_role',
    'public.reserve_ai_run_budget_with_monthly_cap(text,text,integer,text,text,text,bigint,timestamptz)','EXECUTE') then
    raise exception 'service_role must execute the monthly AI budget RPC';
  end if;
end $$;
rollback;
