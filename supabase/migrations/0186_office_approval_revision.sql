-- "Send back with feedback" revision loop for office workflow approvals.
--
-- A reviewer can now send a paused office run back to the producing AI node
-- with written feedback instead of only approving or rejecting. The approval
-- row returns to 'pending' and records the feedback plus a bounded revision
-- history; the run carries a `revision` marker so the runtime can reset the
-- upstream node checkpoints and re-execute them with the feedback injected.

ALTER TABLE public.virtual_office_approvals
  ADD COLUMN IF NOT EXISTS feedback text CHECK (feedback IS NULL OR char_length(feedback) BETWEEN 1 AND 4000),
  ADD COLUMN IF NOT EXISTS revision_count integer NOT NULL DEFAULT 0 CHECK (revision_count >= 0),
  ADD COLUMN IF NOT EXISTS revision_history jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(revision_history) = 'array' AND pg_column_size(revision_history) <= 65536);

ALTER TABLE public.virtual_office_runs
  ADD COLUMN IF NOT EXISTS revision jsonb
    CHECK (revision IS NULL OR (jsonb_typeof(revision) = 'object' AND pg_column_size(revision) <= 16384));

-- The previous 4-argument function is dropped first: it also failed at runtime with
-- "column reference status is ambiguous" (OUT parameter names clash with column names), and keeping it
-- beside the new 5-argument version with a default would make 4-argument calls ambiguous.
DROP FUNCTION IF EXISTS public.resolve_virtual_office_approval(text,text,uuid,text);

-- Replace the atomic approval RPC with a revision-aware version.
--   approved  -> requeue the run downstream of the approval node
--   rejected  -> fail the run (unchanged terminal behaviour)
--   sent_back -> requeue the run with a revision marker so the runtime resets
--                the upstream producing node and re-runs it with the feedback
CREATE OR REPLACE FUNCTION public.resolve_virtual_office_approval(
  p_approval_id text,
  p_org_id text,
  p_actor_user_id uuid,
  p_decision text,
  p_feedback text DEFAULT NULL
) RETURNS TABLE(approval_id text, run_id text, node_id text, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_approval public.virtual_office_approvals%ROWTYPE;
  v_changed integer;
  v_feedback text;
  v_history jsonb;
BEGIN
  IF p_approval_id IS NULL OR p_org_id IS NULL OR p_actor_user_id IS NULL
     OR p_decision NOT IN ('approved', 'rejected', 'sent_back') THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  IF p_decision = 'sent_back' THEN
    v_feedback := btrim(coalesce(p_feedback, ''));
    IF v_feedback = '' THEN
      RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
    END IF;
    IF char_length(v_feedback) > 4000 THEN
      RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
    END IF;
  ELSE
    v_feedback := NULL;
  END IF;

  -- Lock the pending approval row first so the decision and the run transition
  -- stay atomic; concurrent resolvers lose the status='pending' guard below.
  SELECT coalesce(revision_history, '[]'::jsonb) || jsonb_build_array(
    jsonb_build_object(
      'feedback', coalesce(v_feedback, ''),
      'decision', p_decision,
      'sentBy', p_actor_user_id,
      'sentAt', to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    )
  ) INTO v_history
  FROM public.virtual_office_approvals
  WHERE id = p_approval_id AND org_id = p_org_id AND status = 'pending'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- Keep the bounded history from growing without limit (65536 byte CHECK).
  IF pg_column_size(v_history) > 60000 THEN
    v_history := jsonb_path_query_array(v_history, '$[last 2 to last]');
  END IF;

  UPDATE public.virtual_office_approvals
  SET status = 'pending',
      feedback = v_feedback,
      revision_count = revision_count + 1,
      resolved_by = p_actor_user_id,
      resolved_at = now(),
      revision_history = v_history
  WHERE id = p_approval_id AND org_id = p_org_id AND status = 'pending'
  RETURNING * INTO v_approval;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF p_decision = 'sent_back' THEN
    -- The run leaves the waiting_approval pause and re-enters the queue with a
    -- revision marker. The runtime owns resetting the upstream checkpoints.
    UPDATE public.virtual_office_runs
    SET status = 'queued',
        revision = jsonb_build_object(
          'approvalNodeId', v_approval.node_id,
          'feedback', v_feedback,
          'revisionCount', v_approval.revision_count
        ),
        error_code = NULL,
        error_message = NULL,
        finished_at = NULL,
        lease_token = NULL, lease_expires_at = NULL, worker_id = NULL,
        updated_at = now()
    WHERE id = v_approval.run_id AND org_id = p_org_id AND status = 'waiting_approval';
    GET DIAGNOSTICS v_changed = ROW_COUNT;

    IF v_changed <> 1 THEN
      RAISE EXCEPTION 'RUN_NOT_WAITING' USING ERRCODE = '40001';
    END IF;

    RETURN QUERY SELECT v_approval.id, v_approval.run_id, v_approval.node_id, 'sent_back'::text;
    RETURN;
  END IF;

  UPDATE public.virtual_office_runs
  SET status = CASE WHEN p_decision = 'approved' THEN 'queued' ELSE 'failed' END,
      revision = NULL,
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

REVOKE ALL ON FUNCTION public.resolve_virtual_office_approval(text,text,uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_virtual_office_approval(text,text,uuid,text,text) TO service_role;
