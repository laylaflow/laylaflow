-- Remove unnecessary SECURITY DEFINER elevation from webhook delivery reconciliation.
-- The RPC is service_role-only, and service_role already has the required table
-- privileges plus BYPASSRLS. Execute with caller privileges and a pinned path.
ALTER FUNCTION public.reconcile_webhook_delivery_for_endpoint(text, text, integer)
  SECURITY INVOKER;

ALTER FUNCTION public.reconcile_webhook_delivery_for_endpoint(text, text, integer)
  SET search_path = pg_catalog, public, pg_temp;

REVOKE ALL ON FUNCTION public.reconcile_webhook_delivery_for_endpoint(text, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_webhook_delivery_for_endpoint(text, text, integer)
  TO service_role;
