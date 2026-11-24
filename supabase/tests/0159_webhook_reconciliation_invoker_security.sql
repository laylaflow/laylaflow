-- Migration 0159: global webhook delivery reconciliation must not elevate privileges.
DO $$
DECLARE
  v_oid oid := 'public.reconcile_webhook_deliveries(integer)'::regprocedure;
  v_is_definer boolean;
  v_settings text[];
BEGIN
  SELECT prosecdef, proconfig
    INTO v_is_definer, v_settings
    FROM pg_proc
   WHERE oid = v_oid;

  IF v_is_definer THEN
    RAISE EXCEPTION 'Global webhook reconciliation must run as SECURITY INVOKER';
  END IF;

  IF NOT ('search_path=pg_catalog, public, pg_temp' = ANY(COALESCE(v_settings, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'Global webhook reconciliation search_path is not pinned: %', v_settings;
  END IF;

  IF has_function_privilege('anon', v_oid, 'EXECUTE')
     OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'Global webhook reconciliation must remain service_role-only';
  END IF;

  IF NOT has_table_privilege('service_role', 'public.webhook_deliveries', 'SELECT,UPDATE')
     OR NOT has_table_privilege('service_role', 'public.executions', 'SELECT') THEN
    RAISE EXCEPTION 'service_role is missing the table privileges required by the invoker RPC';
  END IF;
END $$;
