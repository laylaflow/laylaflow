-- Social publish idempotency must be unique, seven-day, and service-role-only.
do $$
declare
  v_signature regprocedure;
  v_definition text;
  v_rls boolean;
begin
  if to_regclass('public.social_post_locks') is null then
    raise exception 'FAIL: social_post_locks table is missing';
  end if;

  select relrowsecurity into v_rls
  from pg_class
  where oid = 'public.social_post_locks'::regclass;
  if not v_rls then
    raise exception 'FAIL: social_post_locks must have RLS enabled';
  end if;

  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and tablename = 'social_post_locks'
      and indexdef ilike '%expires_at%'
  ) then
    raise exception 'FAIL: social_post_locks needs an expiry index';
  end if;

  v_signature := to_regprocedure('public.claim_social_post_lock(text, uuid, text, text, uuid, text)');
  if v_signature is null then
    raise exception 'FAIL: claim_social_post_lock RPC is missing';
  end if;
  v_definition := lower(pg_get_functiondef(v_signature));
  if position('interval ''7 days''' in v_definition) = 0
     or position('on conflict' in v_definition) = 0
     or position('expires_at <= now()' in v_definition) = 0 then
    raise exception 'FAIL: idempotency claim must atomically deduplicate and expire after seven days';
  end if;

  if not has_function_privilege('service_role', v_signature, 'EXECUTE')
     or has_function_privilege('anon', v_signature, 'EXECUTE')
     or has_function_privilege('authenticated', v_signature, 'EXECUTE') then
    raise exception 'FAIL: social post lock RPC must be service-role-only';
  end if;
end;
$$;

select 'social post idempotency assertions passed' as result;
