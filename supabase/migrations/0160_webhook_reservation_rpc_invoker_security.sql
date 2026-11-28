-- Webhook delivery reservation RPCs are service_role-only. The service role
-- already has every required table privilege and BYPASSRLS, so SECURITY DEFINER
-- adds no capability and unnecessarily elevates these functions.
ALTER FUNCTION public.reserve_webhook_delivery(text, text, text)
  SECURITY INVOKER;
ALTER FUNCTION public.reserve_webhook_delivery(text, text, text)
  SET search_path = pg_catalog, public, pg_temp;

ALTER FUNCTION public.attach_webhook_delivery(text, text, text)
  SECURITY INVOKER;
ALTER FUNCTION public.attach_webhook_delivery(text, text, text)
  SET search_path = pg_catalog, public, pg_temp;

ALTER FUNCTION public.finish_webhook_delivery(text, text, text, text)
  SECURITY INVOKER;
ALTER FUNCTION public.finish_webhook_delivery(text, text, text, text)
  SET search_path = pg_catalog, public, pg_temp;

ALTER FUNCTION public.release_webhook_delivery(text, text, text)
  SECURITY INVOKER;
ALTER FUNCTION public.release_webhook_delivery(text, text, text)
  SET search_path = pg_catalog, public, pg_temp;

REVOKE ALL ON FUNCTION public.reserve_webhook_delivery(text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_webhook_delivery(text, text, text)
  TO service_role;

REVOKE ALL ON FUNCTION public.attach_webhook_delivery(text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attach_webhook_delivery(text, text, text)
  TO service_role;

REVOKE ALL ON FUNCTION public.finish_webhook_delivery(text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_webhook_delivery(text, text, text, text)
  TO service_role;

REVOKE ALL ON FUNCTION public.release_webhook_delivery(text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_webhook_delivery(text, text, text)
  TO service_role;
