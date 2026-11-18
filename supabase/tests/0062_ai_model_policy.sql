-- Behavioural and security assertions for the per-organization AI model policy.
do $$
declare
  org text := 'org_policy_test';
  ok_count integer;
  rejected boolean;
begin
  insert into public.organizations (id, name, slug) values (org, 'Policy test', org) on conflict (id) do nothing;
  delete from public.ai_model_policies where org_id = org;

  -- A valid policy with fallback inside the allowlist is accepted.
  insert into public.ai_model_policies (org_id, allowed_models, fallback_enabled, fallback_models, max_cost_per_request_microusd)
  values (org, array['anthropic:claude-sonnet-5-5', 'anthropic:claude-haiku-5-5'], true, array['anthropic:claude-haiku-5-5'], 500000);
  delete from public.ai_model_policies where org_id = org;

  -- Each rule below must be rejected by the database itself, not only by the API.
  -- 1. fallback model outside the allowlist
  rejected := false;
  begin
    insert into public.ai_model_policies (org_id, allowed_models, fallback_enabled, fallback_models)
    values (org, array['anthropic:claude-sonnet-5-5'], true, array['openai:gpt-4o-mini']);
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'fallback models outside the allowlist must be rejected'; end if;

  -- 2. fallback models while fallback is disabled
  rejected := false;
  begin
    insert into public.ai_model_policies (org_id, allowed_models, fallback_enabled, fallback_models)
    values (org, null, false, array['openai:gpt-4o-mini']);
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'fallback models without fallback_enabled must be rejected'; end if;

  -- 3. malformed model ids (no provider, unknown provider, injection-looking text)
  rejected := false;
  begin
    insert into public.ai_model_policies (org_id, allowed_models) values (org, array['gpt-4o-mini']);
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'model ids without a provider prefix must be rejected'; end if;
  rejected := false;
  begin
    insert into public.ai_model_policies (org_id, allowed_models) values (org, array['mistral:large']);
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'unknown providers must be rejected'; end if;
  rejected := false;
  begin
    insert into public.ai_model_policies (org_id, allowed_models) values (org, array['openai:gpt-4o"; drop table x;--']);
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'model ids with unsafe characters must be rejected'; end if;

  -- 4. duplicate entries
  rejected := false;
  begin
    insert into public.ai_model_policies (org_id, allowed_models) values (org, array['openai:gpt-4o-mini', 'openai:gpt-4o-mini']);
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'duplicate model ids must be rejected'; end if;

  -- 5. cost ceiling must be a positive, bounded amount
  rejected := false;
  begin
    insert into public.ai_model_policies (org_id, max_cost_per_request_microusd) values (org, 0);
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'a zero cost ceiling must be rejected'; end if;

  -- 6. too many allowed models
  rejected := false;
  begin
    insert into public.ai_model_policies (org_id, allowed_models)
    select org, array_agg('openai:model-' || g) from generate_series(1, 51) g;
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'more than 50 allowed models must be rejected'; end if;

  -- An empty allowlist is legal and means "no model may run".
  insert into public.ai_model_policies (org_id, allowed_models) values (org, '{}');
  select count(*) into ok_count from public.ai_model_policies where org_id = org and cardinality(allowed_models) = 0;
  if ok_count <> 1 then raise exception 'an empty allowlist must be storable'; end if;

  -- updated_at is maintained by the trigger.
  update public.ai_model_policies set updated_at = now() - interval '1 day' where org_id = org;
  update public.ai_model_policies set fallback_enabled = false where org_id = org;
  if (select updated_at from public.ai_model_policies where org_id = org) < now() - interval '1 minute' then
    raise exception 'updated_at must be refreshed on update';
  end if;

  -- Deleting the organization removes its policy.
  delete from public.organizations where id = org;
  if exists (select 1 from public.ai_model_policies where org_id = org) then
    raise exception 'policy rows must cascade with the organization';
  end if;
end $$;

-- Browser roles must never read or change a policy directly.
do $$
begin
  if has_table_privilege('authenticated', 'public.ai_model_policies', 'SELECT')
     or has_table_privilege('authenticated', 'public.ai_model_policies', 'INSERT')
     or has_table_privilege('anon', 'public.ai_model_policies', 'SELECT')
     or has_table_privilege('anon', 'public.ai_model_policies', 'UPDATE') then
    raise exception 'Browser roles must not access ai_model_policies directly';
  end if;
  if not has_table_privilege('service_role', 'public.ai_model_policies', 'UPDATE') then
    raise exception 'Service role must keep server-side access to ai_model_policies';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.ai_model_policies'::regclass) then
    raise exception 'ai_model_policies must have RLS enabled';
  end if;
  if has_function_privilege('authenticated', 'public.ai_model_ids_valid(text[], integer)', 'EXECUTE') then
    raise exception 'ai_model_ids_valid must not be executable by browser roles';
  end if;
end $$;

-- The routing audit column accepts a bounded array of attempts and nothing else.
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'agent_runs' and column_name = 'routing') then
    raise exception 'agent_runs.routing was not created';
  end if;
  if not exists (
    select 1 from pg_constraint where conrelid = 'public.agent_runs'::regclass and conname = 'agent_runs_routing_shape'
      and pg_get_constraintdef(oid) ilike '%jsonb_array_length%6%' and pg_get_constraintdef(oid) ilike '%4096%'
  ) then
    raise exception 'routing must be limited to 6 attempts and 4096 bytes';
  end if;
end $$;
