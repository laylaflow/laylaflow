-- 0126 defined reconcile_agent_orchestration_leases with a self-referencing
-- descendants CTE inside a WITH that lacked RECURSIVE. Postgres rejects that at
-- run time ("relation descendants does not exist"), so every lease sweep failed
-- and abandoned agent runs were never requeued. Same body, with WITH RECURSIVE.
-- search_path keeps the hardening that 0146 applied.
CREATE OR REPLACE FUNCTION public.reconcile_agent_orchestration_leases(p_limit integer DEFAULT 100)
RETURNS TABLE(requeued integer, unknown_outcomes integer, cancelled integer, failed integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_root_ids text[];
  v_root_id text;
  v_requeued integer := 0;
  v_unknown integer := 0;
  v_cancelled integer := 0;
  v_failed integer := 0;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'INVALID_RECONCILIATION_LIMIT' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(array_agg(candidate.root_run_id ORDER BY candidate.root_run_id), ARRAY[]::text[])
    INTO v_root_ids
    FROM (
      SELECT DISTINCT node.root_run_id
        FROM public.agent_orchestration_nodes node
       WHERE node.state = 'running'
         AND (node.lease_expires_at <= v_now OR (node.cancel_requested_at IS NOT NULL AND node.provider_call_state <> 'in_flight'))
       ORDER BY node.root_run_id
       LIMIT p_limit
    ) candidate;

  FOREACH v_root_id IN ARRAY v_root_ids LOOP
    PERFORM 1 FROM public.agent_orchestration_nodes root
     WHERE root.run_id = v_root_id
     FOR UPDATE;
  END LOOP;

  WITH RECURSIVE stale AS (
    SELECT node.run_id
      FROM public.agent_orchestration_nodes node
     WHERE node.root_run_id = ANY(v_root_ids)
       AND node.state = 'running'
       AND (node.lease_expires_at <= v_now OR (node.cancel_requested_at IS NOT NULL AND node.provider_call_state <> 'in_flight'))
     ORDER BY node.root_run_id, node.lease_expires_at NULLS FIRST, node.created_at
     LIMIT p_limit
     FOR UPDATE SKIP LOCKED
  ), changed AS (
    UPDATE public.agent_orchestration_nodes node
       SET state = CASE
             WHEN node.provider_call_state = 'in_flight' THEN 'provider_outcome_unknown'
             WHEN node.cancel_requested_at IS NOT NULL THEN 'cancelled'
             WHEN node.attempt >= 5 THEN 'failed'
             ELSE 'queued'
           END,
           provider_call_state = CASE WHEN node.provider_call_state = 'in_flight' THEN 'unknown' ELSE node.provider_call_state END,
           last_error_code = CASE
             WHEN node.provider_call_state = 'in_flight' THEN 'PROVIDER_OUTCOME_UNKNOWN'
             WHEN node.cancel_requested_at IS NOT NULL THEN 'AGENT_CANCELLED'
             WHEN node.attempt >= 5 THEN 'RECOVERY_ATTEMPTS_EXHAUSTED'
             ELSE NULL
           END,
           finished_at = CASE
             WHEN node.provider_call_state = 'in_flight' OR node.cancel_requested_at IS NOT NULL OR node.attempt >= 5 THEN v_now
             ELSE NULL
           END,
           lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
           lease_generation = node.lease_generation + 1,
           updated_at = v_now
      FROM stale
     WHERE node.run_id = stale.run_id
     RETURNING node.run_id, node.state
  ), terminal_parents AS (
    SELECT run_id FROM changed
     WHERE state IN ('failed','cancelled','provider_outcome_unknown')
  ), descendants(run_id) AS (
    SELECT child.run_id
      FROM public.agent_orchestration_nodes child
      JOIN terminal_parents parent ON child.parent_run_id = parent.run_id
    UNION
    SELECT child.run_id
      FROM public.agent_orchestration_nodes child
      JOIN descendants parent ON child.parent_run_id = parent.run_id
  ), descendant_changed AS (
    UPDATE public.agent_orchestration_nodes node
       SET state = CASE WHEN node.provider_call_state = 'in_flight' THEN 'provider_outcome_unknown' ELSE 'cancelled' END,
           provider_call_state = CASE WHEN node.provider_call_state = 'in_flight' THEN 'unknown' ELSE node.provider_call_state END,
           last_error_code = CASE WHEN node.provider_call_state = 'in_flight' THEN 'PROVIDER_OUTCOME_UNKNOWN' ELSE 'AGENT_PARENT_TERMINAL' END,
           cancel_requested_at = COALESCE(node.cancel_requested_at, v_now),
           finished_at = v_now,
           lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
           lease_generation = node.lease_generation + 1,
           updated_at = v_now
      FROM descendants
     WHERE node.run_id = descendants.run_id
       AND node.state IN ('queued','running','waiting_for_credentials','waiting_for_review','waiting_for_children')
    RETURNING node.state
  ), all_changed AS (
    SELECT state FROM changed
    UNION ALL
    SELECT state FROM descendant_changed
  )
  SELECT count(*) FILTER (WHERE state = 'queued')::integer,
         count(*) FILTER (WHERE state = 'provider_outcome_unknown')::integer,
         count(*) FILTER (WHERE state = 'cancelled')::integer,
         count(*) FILTER (WHERE state = 'failed')::integer
    INTO v_requeued, v_unknown, v_cancelled, v_failed
    FROM all_changed;

  RETURN QUERY SELECT v_requeued, v_unknown, v_cancelled, v_failed;
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_agent_orchestration_leases(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_agent_orchestration_leases(integer) TO service_role;
