-- Structural and privilege contract for Safe Pacing daily reservations.
do $$
declare
  v_usage_rls boolean;
  v_claims_rls boolean;
begin
  if to_regclass('public.social_post_daily_usage') is null then raise exception 'FAIL: daily usage table missing'; end if;
  if to_regclass('public.social_post_daily_claims') is null then raise exception 'FAIL: daily claims table missing'; end if;
  select relrowsecurity into v_usage_rls from pg_class where oid = 'public.social_post_daily_usage'::regclass;
  select relrowsecurity into v_claims_rls from pg_class where oid = 'public.social_post_daily_claims'::regclass;
  if not v_usage_rls or not v_claims_rls then raise exception 'FAIL: RLS must be enabled on both tables'; end if;
  if has_table_privilege('anon', 'public.social_post_daily_usage', 'select') or has_table_privilege('authenticated', 'public.social_post_daily_usage', 'select') then raise exception 'FAIL: browser roles must not read daily usage'; end if;
  if has_table_privilege('anon', 'public.social_post_daily_claims', 'select') or has_table_privilege('authenticated', 'public.social_post_daily_claims', 'select') then raise exception 'FAIL: browser roles must not read daily claims'; end if;
  if not has_function_privilege('service_role', 'public.reserve_social_daily_post(text,text,text,date,integer,text,text)', 'execute') then raise exception 'FAIL: service_role function grant missing'; end if;
  if has_function_privilege('authenticated', 'public.reserve_social_daily_post(text,text,text,date,integer,text,text)', 'execute') then raise exception 'FAIL: authenticated must not execute reservation function'; end if;
end $$;
