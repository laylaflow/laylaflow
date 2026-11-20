-- Durable parent/child agent orchestration.
-- Snapshots are application-encrypted AES-256-GCM envelopes. This table never
-- stores provider API keys, OAuth tokens, raw provider payloads, or tool secrets.
-- The service_role is the only principal allowed to read or mutate execution state.

CREATE TABLE IF NOT EXISTS public.agent_orchestration_nodes (
  run_id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  root_run_id text NOT NULL,
  parent_run_id text,
  depth integer NOT NULL DEFAULT 0 CHECK (depth BETWEEN 0 AND 2),
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued','running','waiting_for_credentials','waiting_for_review','completed','failed','cancelled','provider_outcome_unknown')),
  snapshot_version integer NOT NULL DEFAULT 1 CHECK (snapshot_version > 0),
  snapshot_ciphertext text,
  checkpoint_seq bigint NOT NULL DEFAULT 0 CHECK (checkpoint_seq >= 0),
  checkpoint_kind text CHECK (checkpoint_kind IS NULL OR checkpoint_kind IN ('before_provider_call','after_provider_response','after_tool_result','parent_join')),
  provider_call_state text NOT NULL DEFAULT 'idle'
    CHECK (provider_call_state IN ('idle','in_flight','succeeded','failed','unknown')),
  provider_request_key text,
  lease_owner text,
  lease_token uuid,
  lease_generation bigint NOT NULL DEFAULT 0 CHECK (lease_generation >= 0),
  lease_expires_at timestamptz,
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  cancel_requested_at timestamptz,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CONSTRAINT agent_orchestration_lease_shape CHECK (
    (lease_owner IS NULL AND lease_token IS NULL AND lease_expires_at IS NULL)
    OR (lease_owner IS NOT NULL AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
  ),
  CONSTRAINT agent_orchestration_finished_shape CHECK (
    (state IN ('completed','failed','cancelled','provider_outcome_unknown')) = (finished_at IS NOT NULL)
  ),
  CONSTRAINT agent_orchestration_snapshot_size CHECK (
    snapshot_ciphertext IS NULL OR octet_length(snapshot_ciphertext) <= 2200000
  )
);

CREATE INDEX IF NOT EXISTS agent_orchestration_queue_idx
  ON public.agent_orchestration_nodes (state, created_at)
  WHERE state = 'queued';
CREATE INDEX IF NOT EXISTS agent_orchestration_tree_idx
  ON public.agent_orchestration_nodes (org_id, root_run_id, depth, created_at);
CREATE INDEX IF NOT EXISTS agent_orchestration_expired_lease_idx
  ON public.agent_orchestration_nodes (lease_expires_at)
  WHERE state = 'running' AND lease_expires_at IS NOT NULL;

ALTER TABLE public.agent_orchestration_nodes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agent_orchestration_nodes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.agent_orchestration_nodes TO service_role;
COMMENT ON TABLE public.agent_orchestration_nodes IS
  'Durable agent parent/child execution state. Snapshot ciphertext is versioned and encrypted by the application; secrets and raw provider/tool payloads are forbidden.';

-- A worker may claim queued work, or replace an expired lease only when the
-- last persisted checkpoint is safe and no provider request was left in flight.
-- Ambiguous provider calls are terminally fenced for explicit reconciliation.
CREATE OR REPLACE FUNCTION public.claim_agent_orchestration_node(
  p_worker_id text,
  p_lease_seconds integer DEFAULT 60
)
RETURNS TABLE (
  run_id text, org_id text, user_id uuid, root_run_id text, parent_run_id text,
  depth integer, snapshot_version integer, snapshot_ciphertext text,
  checkpoint_seq bigint, lease_token uuid, lease_generation bigint, attempt integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_node public.agent_orchestration_nodes%ROWTYPE;
  v_token uuid := gen_random_uuid();
BEGIN
  IF p_worker_id IS NULL OR length(trim(p_worker_id)) = 0 OR length(p_worker_id) > 128
     OR p_lease_seconds IS NULL OR p_lease_seconds < 10 OR p_lease_seconds > 300 THEN
    RAISE EXCEPTION 'INVALID_LEASE_REQUEST' USING ERRCODE = '22023';
  END IF;

  -- A cancellation request fences a live worker immediately. If the worker
  -- has not entered a provider call, close the node as cancelled; if it has,
  -- the caller below already classified the ambiguous provider outcome.
  UPDATE public.agent_orchestration_nodes n
     SET state = 'cancelled',
         last_error_code = 'AGENT_CANCELLED',
         finished_at = v_now,
         lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
         lease_generation = lease_generation + 1,
         updated_at = v_now
   WHERE n.state = 'running'
     AND n.cancel_requested_at IS NOT NULL
     AND n.provider_call_state <> 'in_flight';

  -- Expired in-flight provider calls cannot be replayed safely. Mark unknown
  -- before selecting recoverable work; retain the budget reservation for review.
  UPDATE public.agent_orchestration_nodes n
     SET state = 'provider_outcome_unknown',
         provider_call_state = 'unknown',
         last_error_code = 'PROVIDER_OUTCOME_UNKNOWN',
         finished_at = v_now,
         lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
         lease_generation = lease_generation + 1,
         updated_at = v_now
   WHERE n.state = 'running'
     AND n.lease_expires_at <= v_now
     AND n.provider_call_state = 'in_flight';

  SELECT * INTO v_node
    FROM public.agent_orchestration_nodes n
   WHERE (n.state = 'queued' AND n.attempt < 5)
      OR (n.state = 'running' AND n.attempt < 5 AND n.cancel_requested_at IS NULL AND n.lease_expires_at <= v_now AND n.provider_call_state IN ('idle','succeeded','failed'))
   ORDER BY CASE WHEN n.state = 'queued' THEN 0 ELSE 1 END, n.created_at
   LIMIT 1
   FOR UPDATE SKIP LOCKED;

  IF NOT FOUND THEN RETURN; END IF;

  UPDATE public.agent_orchestration_nodes n
     SET state = 'running',
         lease_owner = p_worker_id,
         lease_token = v_token,
         lease_generation = n.lease_generation + 1,
         lease_expires_at = v_now + make_interval(secs => p_lease_seconds),
         attempt = n.attempt + 1,
         updated_at = v_now
   WHERE n.run_id = v_node.run_id
   RETURNING n.* INTO v_node;

  RETURN QUERY SELECT v_node.run_id, v_node.org_id, v_node.user_id, v_node.root_run_id,
    v_node.parent_run_id, v_node.depth, v_node.snapshot_version, v_node.snapshot_ciphertext,
    v_node.checkpoint_seq, v_node.lease_token, v_node.lease_generation, v_node.attempt;
END;
$$;

CREATE OR REPLACE FUNCTION public.heartbeat_agent_orchestration_lease(
  p_run_id text, p_worker_id text, p_lease_token uuid, p_lease_generation bigint,
  p_lease_seconds integer DEFAULT 60
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_count integer;
BEGIN
  IF p_lease_seconds IS NULL OR p_lease_seconds < 10 OR p_lease_seconds > 300 THEN
    RAISE EXCEPTION 'INVALID_LEASE_REQUEST' USING ERRCODE = '22023';
  END IF;
  UPDATE public.agent_orchestration_nodes
     SET lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
         updated_at = clock_timestamp()
   WHERE run_id = p_run_id AND state = 'running'
     AND lease_owner = p_worker_id AND lease_token = p_lease_token
     AND lease_generation = p_lease_generation
     AND lease_expires_at > clock_timestamp()
     AND cancel_requested_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.checkpoint_agent_orchestration_node(
  p_run_id text, p_worker_id text, p_lease_token uuid, p_lease_generation bigint,
  p_snapshot_version integer, p_snapshot_ciphertext text, p_checkpoint_kind text,
  p_provider_call_state text
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_seq bigint;
BEGIN
  IF p_snapshot_version <> 1 OR p_snapshot_ciphertext IS NULL
     OR octet_length(p_snapshot_ciphertext) > 2200000
     OR p_checkpoint_kind NOT IN ('before_provider_call','after_provider_response','after_tool_result','parent_join')
     OR p_provider_call_state NOT IN ('idle','in_flight','succeeded','failed','unknown') THEN
    RAISE EXCEPTION 'INVALID_CHECKPOINT' USING ERRCODE = '22023';
  END IF;

  UPDATE public.agent_orchestration_nodes
     SET snapshot_version = p_snapshot_version,
         snapshot_ciphertext = p_snapshot_ciphertext,
         checkpoint_kind = p_checkpoint_kind,
         provider_call_state = p_provider_call_state,
         checkpoint_seq = checkpoint_seq + 1,
         updated_at = clock_timestamp()
   WHERE run_id = p_run_id AND state = 'running'
     AND lease_owner = p_worker_id AND lease_token = p_lease_token
     AND lease_generation = p_lease_generation
     AND lease_expires_at > clock_timestamp()
     AND cancel_requested_at IS NULL
  RETURNING checkpoint_seq INTO v_seq;
  IF v_seq IS NULL THEN
    RAISE EXCEPTION 'LEASE_FENCED' USING ERRCODE = '40001';
  END IF;
  RETURN v_seq;
END;
$$;

CREATE OR REPLACE FUNCTION public.transition_agent_orchestration_node(
  p_run_id text, p_worker_id text, p_lease_token uuid, p_lease_generation bigint,
  p_next_state text, p_error_code text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_finished timestamptz;
DECLARE v_count integer;
BEGIN
  IF p_next_state NOT IN ('queued','waiting_for_credentials','waiting_for_review','completed','failed','cancelled','provider_outcome_unknown') THEN
    RAISE EXCEPTION 'INVALID_ORCHESTRATION_STATE' USING ERRCODE = '22023';
  END IF;
  v_finished := CASE WHEN p_next_state IN ('completed','failed','cancelled','provider_outcome_unknown') THEN clock_timestamp() ELSE NULL END;
  UPDATE public.agent_orchestration_nodes
     SET state = p_next_state,
         last_error_code = CASE WHEN p_error_code IS NULL THEN NULL ELSE left(p_error_code, 80) END,
         finished_at = v_finished,
         lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
         lease_generation = lease_generation + 1,
         updated_at = clock_timestamp()
   WHERE run_id = p_run_id AND state = 'running'
     AND lease_owner = p_worker_id AND lease_token = p_lease_token
     AND lease_generation = p_lease_generation
     AND lease_expires_at > clock_timestamp();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_agent_orchestration_node(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.heartbeat_agent_orchestration_lease(text, text, uuid, bigint, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.checkpoint_agent_orchestration_node(text, text, uuid, bigint, integer, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.transition_agent_orchestration_node(text, text, uuid, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_agent_orchestration_node(text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.heartbeat_agent_orchestration_lease(text, text, uuid, bigint, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.checkpoint_agent_orchestration_node(text, text, uuid, bigint, integer, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.transition_agent_orchestration_node(text, text, uuid, bigint, text, text) TO service_role;


-- Cancellation is tree-scoped. Queued/waiting descendants are cancelled atomically;
-- in-flight provider calls become unknown because the remote provider may have
-- accepted and billed them even though the local worker is being stopped.
CREATE OR REPLACE FUNCTION public.request_agent_orchestration_cancel(
  p_run_id text, p_org_id text, p_user_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_count integer;
BEGIN
  WITH RECURSIVE root AS (
    SELECT n.root_run_id
      FROM public.agent_orchestration_nodes n
     WHERE n.run_id = p_run_id AND n.org_id = p_org_id AND n.user_id = p_user_id
  ), tree AS (
    SELECT n.run_id
      FROM public.agent_orchestration_nodes n
      JOIN root r ON r.root_run_id = n.run_id
     WHERE n.org_id = p_org_id
    UNION
    SELECT child.run_id
      FROM public.agent_orchestration_nodes child
      JOIN tree parent ON child.parent_run_id = parent.run_id
     WHERE child.org_id = p_org_id
  )
  UPDATE public.agent_orchestration_nodes n
     SET cancel_requested_at = clock_timestamp(),
         state = CASE
           WHEN n.state = 'running' AND n.provider_call_state = 'in_flight' THEN 'provider_outcome_unknown'
           WHEN n.state <> 'running' THEN 'cancelled'
           ELSE n.state
         END,
         provider_call_state = CASE
           WHEN n.state = 'running' AND n.provider_call_state = 'in_flight' THEN 'unknown'
           ELSE n.provider_call_state
         END,
         last_error_code = CASE
           WHEN n.state = 'running' AND n.provider_call_state = 'in_flight' THEN 'PROVIDER_OUTCOME_UNKNOWN'
           ELSE 'AGENT_CANCELLED'
         END,
         finished_at = CASE
           WHEN n.state = 'running' AND n.provider_call_state <> 'in_flight' THEN NULL
           WHEN n.state <> 'running' THEN clock_timestamp()
           WHEN n.provider_call_state = 'in_flight' THEN clock_timestamp()
           ELSE n.finished_at
         END,
         lease_owner = CASE WHEN n.state = 'running' AND n.provider_call_state <> 'in_flight' THEN n.lease_owner ELSE NULL END,
         lease_token = CASE WHEN n.state = 'running' AND n.provider_call_state <> 'in_flight' THEN n.lease_token ELSE NULL END,
         lease_expires_at = CASE WHEN n.state = 'running' AND n.provider_call_state <> 'in_flight' THEN n.lease_expires_at ELSE NULL END,
         lease_generation = CASE WHEN n.state = 'running' AND n.provider_call_state <> 'in_flight' THEN n.lease_generation ELSE n.lease_generation + 1 END,
         updated_at = clock_timestamp()
    FROM tree
   WHERE n.run_id = tree.run_id
     AND n.state IN ('queued','running','waiting_for_credentials','waiting_for_review');
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.request_agent_orchestration_cancel(text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_agent_orchestration_cancel(text, text, uuid) TO service_role;


-- Enforce tree integrity in the database, not only in the TypeScript caller.
-- Root nodes are inserted first; every child must attach to a same-tenant parent
-- in the same tree and be exactly one level deeper (which also prevents cycles).
CREATE OR REPLACE FUNCTION public.validate_agent_orchestration_tree()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_parent public.agent_orchestration_nodes%ROWTYPE;
DECLARE v_root public.agent_orchestration_nodes%ROWTYPE;
DECLARE v_child_count integer;
DECLARE v_descendant_count integer;
BEGIN
  IF NEW.depth = 0 THEN
    IF NEW.parent_run_id IS NOT NULL OR NEW.root_run_id <> NEW.run_id THEN
      RAISE EXCEPTION 'INVALID_ORCHESTRATION_ROOT' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.parent_run_id IS NULL OR NEW.root_run_id = NEW.run_id OR NEW.depth > 2 THEN
    RAISE EXCEPTION 'INVALID_ORCHESTRATION_CHILD' USING ERRCODE = '23514';
  END IF;

  -- Serialize all inserts within one root tree so concurrent workers cannot
  -- exceed the same fan-out or descendant budget.
  SELECT * INTO v_root
    FROM public.agent_orchestration_nodes
   WHERE run_id = NEW.root_run_id
   FOR UPDATE;
  IF NOT FOUND OR v_root.depth <> 0 OR v_root.org_id <> NEW.org_id OR v_root.user_id <> NEW.user_id THEN
    RAISE EXCEPTION 'ORCHESTRATION_ROOT_SCOPE_MISMATCH' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_parent
    FROM public.agent_orchestration_nodes
   WHERE run_id = NEW.parent_run_id
   FOR KEY SHARE;

  IF NOT FOUND OR v_parent.org_id <> NEW.org_id OR v_parent.user_id <> NEW.user_id
     OR v_parent.root_run_id <> NEW.root_run_id OR NEW.depth <> v_parent.depth + 1 THEN
    RAISE EXCEPTION 'ORCHESTRATION_PARENT_SCOPE_MISMATCH' USING ERRCODE = '23514';
  END IF;

  SELECT count(*)::integer INTO v_child_count
    FROM public.agent_orchestration_nodes
   WHERE parent_run_id = NEW.parent_run_id;
  IF v_child_count >= 3 THEN
    RAISE EXCEPTION 'ORCHESTRATION_CHILD_FANOUT_LIMIT' USING ERRCODE = '23514';
  END IF;

  SELECT count(*)::integer INTO v_descendant_count
    FROM public.agent_orchestration_nodes
   WHERE root_run_id = NEW.root_run_id AND run_id <> NEW.root_run_id;
  IF v_descendant_count >= 6 THEN
    RAISE EXCEPTION 'ORCHESTRATION_DESCENDANT_LIMIT' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS agent_orchestration_tree_guard ON public.agent_orchestration_nodes;
CREATE TRIGGER agent_orchestration_tree_guard
  BEFORE INSERT OR UPDATE OF org_id, user_id, root_run_id, parent_run_id, depth
  ON public.agent_orchestration_nodes
  FOR EACH ROW EXECUTE FUNCTION public.validate_agent_orchestration_tree();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.agent_orchestration_nodes'::regclass AND conname = 'agent_orchestration_root_fk') THEN
    ALTER TABLE public.agent_orchestration_nodes
      ADD CONSTRAINT agent_orchestration_root_fk FOREIGN KEY (root_run_id)
      REFERENCES public.agent_orchestration_nodes(run_id) DEFERRABLE INITIALLY DEFERRED;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.agent_orchestration_nodes'::regclass AND conname = 'agent_orchestration_parent_fk') THEN
    ALTER TABLE public.agent_orchestration_nodes
      ADD CONSTRAINT agent_orchestration_parent_fk FOREIGN KEY (parent_run_id)
      REFERENCES public.agent_orchestration_nodes(run_id) DEFERRABLE INITIALLY DEFERRED;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_agent_orchestration_tree() FROM PUBLIC, anon, authenticated;


-- Periodic worker reconciliation makes lease recovery independent of a later
-- queue claim. Safe checkpoints return to queued; ambiguous provider calls are
-- terminally classified; requested cancellations are terminally closed.
CREATE OR REPLACE FUNCTION public.reconcile_agent_orchestration_leases(p_limit integer DEFAULT 100)
RETURNS TABLE(requeued integer, unknown_outcomes integer, cancelled integer, failed integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_now timestamptz := clock_timestamp();
DECLARE v_requeued integer := 0;
DECLARE v_unknown integer := 0;
DECLARE v_cancelled integer := 0;
DECLARE v_failed integer := 0;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'INVALID_RECONCILIATION_LIMIT' USING ERRCODE = '22023';
  END IF;

  WITH stale AS (
    SELECT n.run_id
      FROM public.agent_orchestration_nodes n
     WHERE n.state = 'running'
       AND (n.lease_expires_at <= v_now OR (n.cancel_requested_at IS NOT NULL AND n.provider_call_state <> 'in_flight'))
     ORDER BY n.lease_expires_at NULLS FIRST, n.created_at
     LIMIT p_limit
     FOR UPDATE SKIP LOCKED
  ), changed AS (
    UPDATE public.agent_orchestration_nodes n
       SET state = CASE
             WHEN n.provider_call_state = 'in_flight' THEN 'provider_outcome_unknown'
             WHEN n.cancel_requested_at IS NOT NULL THEN 'cancelled'
             WHEN n.attempt >= 5 THEN 'failed'
             ELSE 'queued'
           END,
           provider_call_state = CASE WHEN n.provider_call_state = 'in_flight' THEN 'unknown' ELSE n.provider_call_state END,
           last_error_code = CASE
             WHEN n.provider_call_state = 'in_flight' THEN 'PROVIDER_OUTCOME_UNKNOWN'
             WHEN n.cancel_requested_at IS NOT NULL THEN 'AGENT_CANCELLED'
             WHEN n.attempt >= 5 THEN 'RECOVERY_ATTEMPTS_EXHAUSTED'
             ELSE NULL
           END,
           finished_at = CASE
             WHEN n.provider_call_state = 'in_flight' OR n.cancel_requested_at IS NOT NULL OR n.attempt >= 5 THEN v_now
             ELSE NULL
           END,
           lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
           lease_generation = n.lease_generation + 1,
           updated_at = v_now
      FROM stale
     WHERE n.run_id = stale.run_id
     RETURNING n.state
  )
  SELECT count(*) FILTER (WHERE state = 'queued')::integer,
         count(*) FILTER (WHERE state = 'provider_outcome_unknown')::integer,
         count(*) FILTER (WHERE state = 'cancelled')::integer,
         count(*) FILTER (WHERE state = 'failed')::integer
    INTO v_requeued, v_unknown, v_cancelled, v_failed
    FROM changed;

  RETURN QUERY SELECT v_requeued, v_unknown, v_cancelled, v_failed;
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_agent_orchestration_leases(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_agent_orchestration_leases(integer) TO service_role;


DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.agent_orchestration_nodes'::regclass
       AND conname = 'agent_orchestration_running_lease_required'
  ) THEN
    ALTER TABLE public.agent_orchestration_nodes
      ADD CONSTRAINT agent_orchestration_running_lease_required CHECK (
        (state = 'running') =
        (lease_owner IS NOT NULL AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
      );
  END IF;
END;
$$;
