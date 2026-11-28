-- Migration 0160: delivery reservation RPCs must not elevate privileges.
DO $$
DECLARE
  v_oid oid;
  v_is_definer boolean;
  v_settings text[];
  v_functions oid[] := ARRAY[
    'public.reserve_webhook_delivery(text,text,text)'::regprocedure,
    'public.attach_webhook_delivery(text,text,text)'::regprocedure,
    'public.finish_webhook_delivery(text,text,text,text)'::regprocedure,
    'public.release_webhook_delivery(text,text,text)'::regprocedure
  ];
BEGIN
  FOREACH v_oid IN ARRAY v_functions LOOP
    SELECT prosecdef, proconfig
      INTO v_is_definer, v_settings
      FROM pg_proc
     WHERE oid = v_oid;

    IF v_is_definer THEN
      RAISE EXCEPTION 'Webhook delivery RPC % must run as SECURITY INVOKER',v_oid::regprocedure;
    END IF;

    IF NOT ('search_path=pg_catalog, public, pg_temp' = ANY(COALESCE(v_settings, ARRAY[]::text[]))) THEN
      RAISE EXCEPTION 'Webhook delivery RPC % search_path is not pinned: %',v_oid::regprocedure,v_settings;
    END IF;

    IF has_function_privilege('anon', v_oid, 'EXECUTE')
       OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
       OR NOT has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Webhook delivery RPC % must remain service_role-only',v_oid::regprocedure;
    END IF;
  END LOOP;

  IF NOT has_table_privilege('service_role', 'public.webhooks', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.webhook_deliveries', 'SELECT,INSERT,UPDATE,DELETE')
     OR NOT has_table_privilege('service_role', 'public.executions', 'SELECT') THEN
    RAISE EXCEPTION 'service_role is missing table privileges required by invoker webhook RPCs';
  END IF;
END $$;
