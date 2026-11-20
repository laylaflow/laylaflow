-- Structural assertion for the webhook_deliveries RLS hardening (0127).
--
-- webhook_deliveries stores raw provider webhook payload bodies; browser
-- roles must have neither the privilege (0016/0018) nor the RLS exemption
-- (0127) to reach it, and the service role must retain server-side access
-- for the delivery recorder and retention sweeps.
do $$
declare
  rls_enabled boolean;
begin
  if to_regclass('public.webhook_deliveries') is null then
    raise exception 'webhook_deliveries table was not created';
  end if;
  select relrowsecurity into rls_enabled from pg_class where oid = 'public.webhook_deliveries'::regclass;
  if not rls_enabled then
    raise exception 'webhook_deliveries must have RLS enabled';
  end if;
  if has_table_privilege('authenticated', 'public.webhook_deliveries', 'SELECT')
     or has_table_privilege('anon', 'public.webhook_deliveries', 'SELECT') then
    raise exception 'Browser roles must not read webhook_deliveries (it holds provider payload bodies)';
  end if;
  if not has_table_privilege('service_role', 'public.webhook_deliveries', 'SELECT')
     or not has_table_privilege('service_role', 'public.webhook_deliveries', 'INSERT') then
    raise exception 'Service role must retain access to webhook_deliveries';
  end if;
end $$;
