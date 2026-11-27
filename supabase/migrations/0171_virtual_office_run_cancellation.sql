-- Cancel queued, running or approval-paused office runs atomically and fence
-- any worker that still holds an older lease token/generation.
CREATE OR REPLACE FUNCTION public.cancel_virtual_office_run(
  p_run_id text,
  p_org_id text
) RETURNS TABLE(run_id text, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_run_id text;
BEGIN
  IF p_run_id IS NULL OR p_org_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  UPDATE public.virtual_office_runs
  SET status = 'cancelled',
      error_code = 'OFFICE_RUN_CANCELLED',
      error_message = 'The office run was cancelled by an administrator.',
      finished_at = now(),
      lease_token = NULL,
      lease_expires_at = NULL,
      worker_id = NULL,
      updated_at = now()
  WHERE id = p_run_id
    AND org_id = p_org_id
    AND status IN ('queued', 'running', 'waiting_approval')
  RETURNING id INTO v_run_id;

  IF v_run_id IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.virtual_office_approvals
  SET status = 'cancelled',
      resolved_at = now()
  WHERE run_id = v_run_id
    AND org_id = p_org_id
    AND status = 'pending';

  UPDATE public.virtual_office_run_steps
  SET status = 'failed',
      error_code = 'OFFICE_RUN_CANCELLED',
      error_message = 'The run was cancelled while this node was unfinished. Its external outcome may be unknown; do not replay this run.',
      finished_at = now()
  WHERE run_id = v_run_id
    AND org_id = p_org_id
    AND status IN ('running', 'waiting_approval');

  RETURN QUERY SELECT v_run_id, 'cancelled'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_virtual_office_run(text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_virtual_office_run(text,text) TO service_role;

COMMENT ON FUNCTION public.cancel_virtual_office_run(text,text) IS
  'Atomically cancels an office run, closes pending approvals, and fences the worker lease.';
