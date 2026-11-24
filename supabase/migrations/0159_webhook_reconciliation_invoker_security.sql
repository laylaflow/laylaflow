-- The global reconciliation RPC is service_role-only and service_role already
-- has the exact table privileges it needs. Remove the unnecessary owner-privilege
-- elevation and pin name resolution to trusted schemas.
ALTER FUNCTION public.reconcile_webhook_deliveries(integer)
  SECURITY INVOKER;

ALTER FUNCTION public.reconcile_webhook_deliveries(integer)
  SET search_path = pg_catalog, public, pg_temp;

REVOKE ALL ON FUNCTION public.reconcile_webhook_deliveries(integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_webhook_deliveries(integer)
  TO service_role;
