-- 20261209060846_sensitive_column_backfill_rpc.sql
-- Compare-and-set backfill for legacy plaintext JSONB values.
-- Encryption is performed by the application using DATA_ENCRYPTION_KEY.
-- This RPC only persists a validated envelope when the source value is unchanged.

CREATE OR REPLACE FUNCTION public.backfill_sensitive_column_batch(
  p_table text,
  p_column text,
  p_rows jsonb
)
RETURNS TABLE(updated_count integer, skipped_count integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_item jsonb;
  v_id text;
  v_ciphertext text;
  v_expected jsonb;
  v_row_count integer;
BEGIN
  IF p_table IS NULL OR p_column IS NULL THEN
    RAISE EXCEPTION 'sensitive table and column are required';
  END IF;

  IF NOT (
    (p_table = 'executions' AND p_column IN ('trigger_data', 'context', 'error'))
    OR (p_table = 'node_executions' AND p_column IN ('input', 'output', 'error'))
    OR (p_table = 'audit_logs' AND p_column = 'metadata')
    OR (p_table = 'virtual_office_runs' AND p_column IN ('context', 'job'))
    OR (p_table = 'office_run_steps' AND p_column IN ('input', 'output'))
  ) THEN
    RAISE EXCEPTION 'unsupported sensitive column';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'backfill rows must be a JSON array';
  END IF;

  IF jsonb_array_length(p_rows) < 1 OR jsonb_array_length(p_rows) > 100 THEN
    RAISE EXCEPTION 'backfill batch must contain between 1 and 100 rows';
  END IF;

  updated_count := 0;
  skipped_count := 0;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_rows)
  LOOP
    IF jsonb_typeof(v_item) IS DISTINCT FROM 'object'
      OR NOT (v_item ? 'id')
      OR NOT (v_item ? 'expected')
      OR jsonb_typeof(v_item->'id') IS DISTINCT FROM 'string'
      OR jsonb_typeof(v_item->'ciphertext') IS DISTINCT FROM 'string'
    THEN
      RAISE EXCEPTION 'invalid sensitive-column backfill row';
    END IF;

    v_id := v_item->>'id';
    v_ciphertext := v_item->>'ciphertext';
    v_expected := v_item->'expected';

    IF (
      (p_table IN ('virtual_office_runs', 'office_run_steps')
        AND v_id !~ '^[A-Za-z0-9_-]{1,128}$')
      OR
      (p_table NOT IN ('virtual_office_runs', 'office_run_steps')
        AND v_id !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')
      OR v_ciphertext !~ '^v1:[0-9a-f]{8}:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$'
      OR length(split_part(v_ciphertext, ':', 5)) % 2 <> 0
    ) THEN
      RAISE EXCEPTION 'invalid sensitive-column backfill payload';
    END IF;

    -- Office run identifiers are prefixed text primary keys; the other
    -- sensitive tables use UUID primary keys. %I quotes the allowlisted
    -- identifiers; all values remain bound parameters.
    IF p_table IN ('virtual_office_runs', 'office_run_steps') THEN
      EXECUTE format(
        'UPDATE public.%I SET %I = to_jsonb($1::text) WHERE id = $2::text AND %I IS NOT DISTINCT FROM $3',
        p_table, p_column, p_column
      ) USING v_ciphertext, v_id, v_expected;
    ELSE
      EXECUTE format(
        'UPDATE public.%I SET %I = to_jsonb($1::text) WHERE id = $2::uuid AND %I IS NOT DISTINCT FROM $3',
        p_table, p_column, p_column
      ) USING v_ciphertext, v_id, v_expected;
    END IF;

    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    IF v_row_count = 1 THEN
      updated_count := updated_count + 1;
    ELSE
      skipped_count := skipped_count + 1;
    END IF;
  END LOOP;

  RETURN NEXT;
END;
$function$;

REVOKE ALL ON FUNCTION public.backfill_sensitive_column_batch(text, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.backfill_sensitive_column_batch(text, text, jsonb)
  TO service_role;

COMMENT ON FUNCTION public.backfill_sensitive_column_batch(text, text, jsonb)
  IS 'Compare-and-set backfill for legacy plaintext sensitive JSONB columns; caller supplies AES-256-GCM envelopes.';
