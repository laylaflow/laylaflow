-- Migration 0238: external provider writes are claimed once and ambiguous outcomes stay fenced.
-- Runs only against the disposable local database; all fixtures are rolled back.
BEGIN;
DO $$
DECLARE
  v_suffix text := replace(gen_random_uuid()::text, '-', '');
  v_execution text := 'external-write-exec-' || v_suffix;
  v_node text := 'external-write-node-' || v_suffix;
  v_write text := repeat('a', 64);
  v_state jsonb;
  v_finished boolean;
  v_attempt_token uuid;
  v_rejected boolean := false;
BEGIN
  IF to_regclass('public.external_write_ledger') IS NULL THEN
    RAISE EXCEPTION 'external_write_ledger table is missing';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.external_write_ledger'::regclass) THEN
    RAISE EXCEPTION 'external_write_ledger RLS must remain enabled';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.external_write_ledger'::regclass
      AND contype='u'
      AND pg_get_constraintdef(oid) LIKE '%execution_id, node_id, write_key%'
  ) THEN RAISE EXCEPTION 'External write unique claim key is missing'; END IF;
  IF has_table_privilege('anon','public.external_write_ledger','SELECT')
     OR has_table_privilege('authenticated','public.external_write_ledger','SELECT')
     OR has_table_privilege('anon','public.external_write_ledger','INSERT')
     OR has_table_privilege('authenticated','public.external_write_ledger','UPDATE') THEN
    RAISE EXCEPTION 'Browser roles must not access the external write ledger';
  END IF;
  IF has_function_privilege('anon','public.claim_external_write(text,text,text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.claim_external_write(text,text,text,text,text)','EXECUTE')
     OR has_function_privilege('anon','public.finish_external_write(text,text,text,uuid,text,jsonb,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.finish_external_write(text,text,text,uuid,text,jsonb,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.claim_external_write(text,text,text,text,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.finish_external_write(text,text,text,uuid,text,jsonb,text)','EXECUTE') THEN
    RAISE EXCEPTION 'External write RPCs must remain service_role-only';
  END IF;

  -- The RPC must reject browser-role claims even when invoked by a privileged SQL session.
  PERFORM set_config('request.jwt.claim.role','authenticated',true);
  BEGIN
    PERFORM public.claim_external_write(v_execution,v_node,v_write,'org-test','create_charge');
  EXCEPTION WHEN OTHERS THEN
    -- The attempt-fencing RPC rejects with a plain 'service_role required' exception (no SQLSTATE), so match on the message.
    IF SQLERRM LIKE '%service_role required%' THEN v_rejected := true; ELSE RAISE; END IF;
  END;
  IF NOT v_rejected THEN RAISE EXCEPTION 'Non-service role unexpectedly claimed an external write'; END IF;

  PERFORM set_config('request.jwt.claim.role','service_role',true);
  v_state := public.claim_external_write(v_execution,v_node,v_write,'org-test','create_charge');
  IF v_state->>'state' <> 'claimed' THEN
    RAISE EXCEPTION 'First claim must be claimed, got %',v_state;
  END IF;

  v_state := public.claim_external_write(v_execution,v_node,v_write,'org-test','create_charge');
  IF v_state->>'state' <> 'in_flight' THEN
    RAISE EXCEPTION 'Duplicate claim during an unresolved attempt must be in_flight, got %',v_state;
  END IF;

  -- An ambiguous provider outcome deliberately has no finish call. Reclaiming
  -- the same write must remain blocked after the original worker disappears.
  v_state := public.claim_external_write(v_execution,v_node,v_write,'org-test','create_charge');
  IF v_state->>'state' <> 'in_flight' THEN
    RAISE EXCEPTION 'Ambiguous outcome must remain fenced, got %',v_state;
  END IF;

  SELECT claim_token INTO v_attempt_token FROM public.external_write_ledger WHERE execution_id=v_execution AND node_id=v_node AND write_key=v_write;
  v_finished := public.finish_external_write(v_execution,v_node,v_write,v_attempt_token,'done','{"provider_id":"remote-1"}'::jsonb,NULL);
  IF NOT v_finished THEN RAISE EXCEPTION 'Current in-flight write should accept its definitive result'; END IF;
  v_finished := public.finish_external_write(v_execution,v_node,v_write,v_attempt_token,'failed',NULL,'LATE_FAILURE');
  IF v_finished THEN RAISE EXCEPTION 'A stale/second finish must not overwrite a terminal result'; END IF;

  v_state := public.claim_external_write(v_execution,v_node,v_write,'org-test','create_charge');
  IF v_state->>'state' <> 'done' OR v_state->'result'->>'provider_id' <> 'remote-1' THEN
    RAISE EXCEPTION 'Completed replay must return the recorded result without reclaiming, got %',v_state;
  END IF;

  -- A definitive provider rejection is retryable: failed -> in_flight -> done.
  v_state := public.claim_external_write(v_execution,v_node,repeat('b',64),'org-test','send_message');
  IF v_state->>'state' <> 'claimed' OR v_state->>'claim_token' IS NULL THEN RAISE EXCEPTION 'Second write must be claimable'; END IF;
  SELECT claim_token INTO v_attempt_token FROM public.external_write_ledger WHERE execution_id=v_execution AND node_id=v_node AND write_key=repeat('b',64);
  v_finished := public.finish_external_write(v_execution,v_node,repeat('b',64),v_attempt_token,'failed',NULL,'RATE_LIMITED');
  IF NOT v_finished THEN RAISE EXCEPTION 'Definitive provider error should be recorded'; END IF;
  v_state := public.claim_external_write(v_execution,v_node,repeat('b',64),'org-test','send_message');
  IF v_state->>'state' <> 'claimed' THEN
    RAISE EXCEPTION 'Definitively failed write should be claimable again, got %',v_state;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.external_write_ledger
    WHERE execution_id=v_execution AND node_id=v_node AND write_key=repeat('b',64)
      AND status='in_flight' AND error_code IS NULL
  ) THEN RAISE EXCEPTION 'Retry claim must clear prior error and atomically restore in_flight'; END IF;
END $$;
ROLLBACK;
