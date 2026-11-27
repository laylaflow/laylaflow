-- Resolve the office approval and transition its paused run atomically.
CREATE OR REPLACE FUNCTION public.resolve_virtual_office_approval(
  p_approval_id text,
  p_org_id text,
  p_actor_user_id uuid,
  p_decision text
) RETURNS TABLE(approval_id text, run_id text, node_id text, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_approval public.virtual_office_approvals%ROWTYPE;
  v_changed integer;
BEGIN
  IF p_approval_id IS NULL OR p_org_id IS NULL OR p_actor_user_id IS NULL
     OR p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  UPDATE public.virtual_office_approvals
  SET status = p_decision, resolved_by = p_actor_user_id, resolved_at = now()
  WHERE id = p_approval_id AND org_id = p_org_id AND status = 'pending'
  RETURNING * INTO v_approval;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.virtual_office_runs
  SET status = CASE WHEN p_decision = 'approved' THEN 'queued' ELSE 'failed' END,
      error_code = CASE WHEN p_decision = 'rejected' THEN 'OFFICE_APPROVAL_REJECTED' ELSE NULL END,
      error_message = CASE WHEN p_decision = 'rejected' THEN 'A required office approval was rejected.' ELSE NULL END,
      finished_at = CASE WHEN p_decision = 'rejected' THEN now() ELSE NULL END,
      lease_token = NULL, lease_expires_at = NULL, worker_id = NULL,
      updated_at = now()
  WHERE id = v_approval.run_id AND org_id = p_org_id AND status = 'waiting_approval';
  GET DIAGNOSTICS v_changed = ROW_COUNT;

  IF v_changed <> 1 THEN
    RAISE EXCEPTION 'RUN_NOT_WAITING' USING ERRCODE = '40001';
  END IF;

  IF p_decision = 'rejected' THEN
    UPDATE public.virtual_office_run_steps
    SET status = 'failed',
        error_code = 'OFFICE_APPROVAL_REJECTED',
        error_message = 'A required office approval was rejected.',
        finished_at = now()
    WHERE run_id = v_approval.run_id AND org_id = p_org_id
      AND node_id = v_approval.node_id AND status = 'waiting_approval';
  END IF;

  RETURN QUERY SELECT v_approval.id, v_approval.run_id, v_approval.node_id, p_decision;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_virtual_office_approval(text,text,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_virtual_office_approval(text,text,uuid,text) TO service_role;
