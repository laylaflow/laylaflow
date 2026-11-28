-- Approval TTL: make the 'expired' status reachable for office approvals.
--
-- An approval node can declare `expiresInMinutes` in its config. The runtime
-- persists that deadline as `expires_at` when the approval row is created.
-- A service-role sweep (driven by the office worker's recovery loop) expires
-- overdue pending approvals and fences their run: a run paused at
-- 'waiting_approval' is failed with OFFICE_APPROVAL_EXPIRED so it cannot
-- resume through an approval that no longer exists. Runs that already left
-- the checkpoint keep their outcome; only the stale approval row is closed.

ALTER TABLE public.virtual_office_approvals
  ADD COLUMN IF NOT EXISTS expires_at timestamptz;

CREATE INDEX IF NOT EXISTS virtual_office_approvals_pending_expiry_idx
  ON public.virtual_office_approvals (expires_at)
  WHERE status = 'pending' AND expires_at IS NOT NULL;

-- Expires overdue pending approvals in one bounded batch. Returns the number
-- of approvals expired. Safe to call concurrently: rows are locked
-- FOR UPDATE SKIP LOCKED and every transition is status-guarded.
CREATE OR REPLACE FUNCTION public.expire_stale_virtual_office_approvals(
  p_batch integer DEFAULT 25
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_batch integer;
  v_expired integer := 0;
  v_approval record;
  v_run_changed integer;
BEGIN
  IF p_batch IS NULL OR p_batch < 1 OR p_batch > 200 THEN
    v_batch := 25;
  ELSE
    v_batch := p_batch;
  END IF;

  FOR v_approval IN
    SELECT id, org_id, run_id, node_id
    FROM public.virtual_office_approvals
    WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= now()
    ORDER BY expires_at ASC
    LIMIT v_batch
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.virtual_office_approvals
    SET status = 'expired',
        resolved_by = NULL,
        resolved_at = now()
    WHERE id = v_approval.id
      AND org_id = v_approval.org_id
      AND status = 'pending';
    IF NOT FOUND THEN CONTINUE; END IF;
    v_expired := v_expired + 1;

    -- Fence the run: only a run still paused at this approval's checkpoint
    -- is failed. A run that was approved, rejected, sent back for revision
    -- or already terminal keeps its outcome.
    UPDATE public.virtual_office_runs
    SET status = 'failed',
        error_code = 'OFFICE_APPROVAL_EXPIRED',
        error_message = 'The approval request expired before a manager reviewed it.',
        finished_at = now(),
        lease_token = NULL, lease_expires_at = NULL, worker_id = NULL,
        updated_at = now()
    WHERE id = v_approval.run_id
      AND org_id = v_approval.org_id
      AND status = 'waiting_approval';
    GET DIAGNOSTICS v_run_changed = ROW_COUNT;

    IF v_run_changed = 1 THEN
      UPDATE public.virtual_office_run_steps
      SET status = 'failed',
          error_code = 'OFFICE_APPROVAL_EXPIRED',
          error_message = 'The approval request expired before a manager reviewed it.',
          finished_at = now()
      WHERE run_id = v_approval.run_id
        AND org_id = v_approval.org_id
        AND node_id = v_approval.node_id
        AND status = 'waiting_approval';
    END IF;
  END LOOP;

  RETURN v_expired;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_stale_virtual_office_approvals(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_virtual_office_approvals(integer) TO service_role;
