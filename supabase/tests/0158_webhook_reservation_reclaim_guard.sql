-- Migration 0158: stale webhook reservations must not orphan existing executions.
BEGIN;
DO $$
DECLARE
  v_org text := 'webhook-reservation-' || replace(gen_random_uuid()::text, '-', '');
  v_project text := 'webhook-project-' || replace(gen_random_uuid()::text, '-', '');
  v_workflow text := 'webhook-workflow-' || replace(gen_random_uuid()::text, '-', '');
  v_webhook text := 'webhook-endpoint-' || replace(gen_random_uuid()::text, '-', '');
  v_pending_exec text := 'webhook-pending-' || replace(gen_random_uuid()::text, '-', '');
  v_failed_exec text := 'webhook-failed-' || replace(gen_random_uuid()::text, '-', '');
  v_pending_result jsonb;
  v_orphan_result jsonb;
  v_failed_result jsonb;
BEGIN
  INSERT INTO public.organizations(id,name,slug)
  VALUES(v_org,'Webhook reservation migration test',v_org);
  INSERT INTO public.projects(id,name,org_id)
  VALUES(v_project,'Webhook reservation project',v_org);
  INSERT INTO public.workflows(id,name,project_id,definition)
  VALUES(v_workflow,'Webhook reservation workflow',v_project,'{"nodes":[],"edges":[],"variables":[]}'::jsonb);
  INSERT INTO public.webhooks(id,project_id,workflow_id,path,secret)
  VALUES(v_webhook,v_project,v_workflow,'/reservation-test/'||v_webhook,'disposable-test-secret');

  INSERT INTO public.executions(id,workflow_id,project_id,status,source_webhook_id)
  VALUES
    (v_pending_exec,v_workflow,v_project,'pending',v_webhook),
    (v_failed_exec,v_workflow,v_project,'failed',v_webhook);

  INSERT INTO public.webhook_deliveries(webhook_id,idempotency_key,execution_id,reservation_token,status,attached_at,created_at)
  VALUES
    (v_webhook,'pending-execution',NULL,v_pending_exec,'pending',NULL,now()-interval '3 minutes'),
    (v_webhook,'orphaned-reservation',NULL,'exec-no-existing-row','pending',NULL,now()-interval '3 minutes'),
    (v_webhook,'failed-execution',NULL,v_failed_exec,'pending',NULL,now()-interval '3 minutes');

  v_pending_result := public.reserve_webhook_delivery(v_webhook,'pending-execution','exec-new-pending');
  IF COALESCE((v_pending_result->>'reserved')::boolean,true)
     OR COALESCE((v_pending_result->>'recovery_pending')::boolean,false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Existing pending execution must keep its original reservation: %',v_pending_result;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.webhook_deliveries
    WHERE webhook_id=v_webhook AND idempotency_key='pending-execution'
      AND reservation_token=v_pending_exec AND execution_id IS NULL
  ) THEN RAISE EXCEPTION 'Pending execution reservation token was overwritten'; END IF;

  v_orphan_result := public.reserve_webhook_delivery(v_webhook,'orphaned-reservation','exec-new-orphan');
  IF (v_orphan_result->>'reserved')::boolean IS NOT TRUE
     OR (v_orphan_result->>'reclaimed')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'Stale reservation without an execution should be reclaimable: %',v_orphan_result;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.webhook_deliveries
    WHERE webhook_id=v_webhook AND idempotency_key='orphaned-reservation'
      AND reservation_token='exec-new-orphan'
  ) THEN RAISE EXCEPTION 'Orphaned reservation was not assigned the new token'; END IF;

  v_failed_result := public.reserve_webhook_delivery(v_webhook,'failed-execution','exec-new-failed');
  IF (v_failed_result->>'reserved')::boolean IS NOT TRUE
     OR (v_failed_result->>'reclaimed')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'Matching failed execution reservation should be reclaimable: %',v_failed_result;
  END IF;
END $$;
ROLLBACK;
