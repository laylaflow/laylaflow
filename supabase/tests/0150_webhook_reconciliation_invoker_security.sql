-- Migration 0150: webhook delivery reconciliation must not run with owner privileges.
DO $$
DECLARE
  v_oid oid := 'public.reconcile_webhook_delivery_for_endpoint(text,text,integer)'::regprocedure;
  v_is_definer boolean;
  v_settings text[];
BEGIN
  SELECT prosecdef, proconfig
    INTO v_is_definer, v_settings
    FROM pg_proc
   WHERE oid = v_oid;

  IF v_is_definer THEN
    RAISE EXCEPTION 'Webhook reconciliation must run as SECURITY INVOKER';
  END IF;

  IF NOT ('search_path=pg_catalog, public, pg_temp' = ANY(COALESCE(v_settings, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'Webhook reconciliation search_path is not pinned: %', v_settings;
  END IF;

  IF has_function_privilege('anon', v_oid, 'EXECUTE')
     OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'Webhook reconciliation must remain service_role-only';
  END IF;

  IF NOT has_table_privilege('service_role', 'public.webhooks', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.webhook_deliveries', 'SELECT,UPDATE')
     OR NOT has_table_privilege('service_role', 'public.executions', 'SELECT') THEN
    RAISE EXCEPTION 'service_role is missing the table privileges required by the invoker RPC';
  END IF;
END $$;
