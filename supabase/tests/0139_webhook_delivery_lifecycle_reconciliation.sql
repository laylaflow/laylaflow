-- Migration 0139: endpoint-scoped repair only advances attached, pending deliveries
-- whose execution still exists in the same project.
BEGIN;
DO $$
DECLARE
  v_org text := 'webhook-lifecycle-' || replace(gen_random_uuid()::text, '-', '');
  v_project text := 'webhook-project-' || replace(gen_random_uuid()::text, '-', '');
  v_workflow text := 'webhook-workflow-' || replace(gen_random_uuid()::text, '-', '');
  v_webhook text := 'webhook-endpoint-' || replace(gen_random_uuid()::text, '-', '');
  v_exec_attached text := 'webhook-exec-attached-' || replace(gen_random_uuid()::text, '-', '');
  v_exec_unattached text := 'webhook-exec-unattached-' || replace(gen_random_uuid()::text, '-', '');
  v_exec_queued text := 'webhook-exec-queued-' || replace(gen_random_uuid()::text, '-', '');
  v_repaired integer;
  v_rls boolean;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='executions' AND column_name='source_webhook_id'
  ) THEN RAISE EXCEPTION 'executions.source_webhook_id is missing'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.executions'::regclass
      AND contype='f'
      AND confrelid='public.webhooks'::regclass
      AND confdeltype='n'
  ) THEN RAISE EXCEPTION 'source_webhook_id must use ON DELETE SET NULL'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname='public' AND indexname='idx_executions_source_webhook_created'
  ) THEN RAISE EXCEPTION 'Source webhook execution index is missing'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc
    WHERE oid='public.reconcile_webhook_delivery_for_endpoint(text,text,integer)'::regprocedure
      AND NOT prosecdef
      AND 'search_path=pg_catalog, public, pg_temp' = ANY(COALESCE(proconfig, ARRAY[]::text[]))
  ) THEN RAISE EXCEPTION 'Endpoint reconciliation RPC must be SECURITY INVOKER with a pinned search_path'; END IF;

  IF has_function_privilege('anon','public.reconcile_webhook_delivery_for_endpoint(text,text,integer)','EXECUTE')
     OR has_function_privilege('authenticated','public.reconcile_webhook_delivery_for_endpoint(text,text,integer)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.reconcile_webhook_delivery_for_endpoint(text,text,integer)','EXECUTE') THEN
    RAISE EXCEPTION 'Endpoint reconciliation RPC must be service_role-only';
  END IF;

  INSERT INTO public.organizations(id,name,slug)
  VALUES(v_org,'Webhook lifecycle migration test',v_org);
  INSERT INTO public.projects(id,name,org_id)
  VALUES(v_project,'Webhook lifecycle project',v_org);
  INSERT INTO public.workflows(id,name,project_id,definition)
  VALUES(v_workflow,'Webhook lifecycle workflow',v_project,'{"nodes":[],"edges":[],"variables":[]}'::jsonb);
  INSERT INTO public.webhooks(id,project_id,workflow_id,path,secret)
  VALUES(v_webhook,v_project,v_workflow,'/migration-test/'||v_webhook,'disposable-test-secret');

  INSERT INTO public.executions(id,workflow_id,project_id,status,source_webhook_id)
  VALUES
    (v_exec_attached,v_workflow,v_project,'pending',v_webhook),
    (v_exec_unattached,v_workflow,v_project,'pending',v_webhook),
    (v_exec_queued,v_workflow,v_project,'pending',v_webhook);

  INSERT INTO public.webhook_deliveries(webhook_id,idempotency_key,execution_id,status,attached_at)
  VALUES
    (v_webhook,'attached',v_exec_attached,'pending',now()-interval '5 minutes'),
    (v_webhook,'unattached',NULL,'pending',NULL),
    (v_webhook,'already-queued',v_exec_queued,'queued',now()-interval '5 minutes');

  v_repaired := public.reconcile_webhook_delivery_for_endpoint(v_webhook,v_project,100);
  IF v_repaired <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one attached pending delivery to be repaired, got %',v_repaired;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.webhook_deliveries
    WHERE webhook_id=v_webhook AND idempotency_key='attached' AND status='queued'
  ) THEN RAISE EXCEPTION 'Attached pending delivery was not advanced to queued'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.webhook_deliveries
    WHERE webhook_id=v_webhook AND idempotency_key='unattached' AND status='pending' AND execution_id IS NULL
  ) THEN RAISE EXCEPTION 'Unattached reservation must remain pending'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.webhook_deliveries
    WHERE webhook_id=v_webhook AND idempotency_key='already-queued' AND status='queued'
  ) THEN RAISE EXCEPTION 'Already queued delivery must remain unchanged'; END IF;

  BEGIN
    PERFORM public.reconcile_webhook_delivery_for_endpoint(v_webhook,'wrong-project-'||v_org,100);
    RAISE EXCEPTION 'Wrong-project reconciliation should have been rejected';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'webhook endpoint not found in project' THEN RAISE; END IF;
  END;
END $$;
ROLLBACK;
