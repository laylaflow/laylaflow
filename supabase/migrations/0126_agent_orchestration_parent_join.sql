-- Durable parent/child join state for the agent orchestration worker.
-- Child results remain inside each child's authenticated encrypted snapshot.
-- A parent is made claimable only after every direct child has reached a terminal state.

ALTER TABLE public.agent_orchestration_nodes
  DROP CONSTRAINT IF EXISTS agent_orchestration_nodes_state_check;

ALTER TABLE public.agent_orchestration_nodes
  ADD CONSTRAINT agent_orchestration_nodes_state_check CHECK (
    state IN ('queued','running','waiting_for_credentials','waiting_for_review','waiting_for_children',
              'completed','failed','cancelled','provider_outcome_unknown')
  );

CREATE INDEX IF NOT EXISTS agent_orchestration_parent_join_idx
  ON public.agent_orchestration_nodes (parent_run_id, state, created_at)
  WHERE parent_run_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.transition_agent_orchestration_node(
  p_run_id text, p_worker_id text, p_lease_token uuid, p_lease_generation bigint,
  p_next_state text, p_error_code text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_finished timestamptz;
  v_parent_run_id text;
  v_count integer;
  v_effective_state text;
  v_provider_call_state text;
  v_root_run_id text;
BEGIN
  IF p_next_state NOT IN ('queued','waiting_for_credentials','waiting_for_review','waiting_for_children',
                          'completed','failed','cancelled','provider_outcome_unknown') THEN
    RAISE EXCEPTION 'INVALID_ORCHESTRATION_STATE' USING ERRCODE = '22023';
  END IF;
  -- All tree mutations lock the root first. This consistent lock order
  -- prevents cancellation/child-transition deadlocks.
  SELECT node.root_run_id INTO v_root_run_id
    FROM public.agent_orchestration_nodes node
   WHERE node.run_id = p_run_id;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.agent_orchestration_nodes
   WHERE run_id = v_root_run_id
   FOR UPDATE;

  -- Lock and inspect the active lease before deciding its terminal outcome.
  SELECT node.provider_call_state INTO v_provider_call_state
    FROM public.agent_orchestration_nodes node
   WHERE node.run_id = p_run_id AND node.state = 'running'
     AND node.lease_owner = p_worker_id AND node.lease_token = p_lease_token
     AND node.lease_generation = p_lease_generation
     AND node.lease_expires_at > clock_timestamp()
     AND node.cancel_requested_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  -- Never mark a node terminal while a provider request is still in flight:
  -- the provider may have accepted and billed it before the worker lost its response.
  -- Also close the child-finished-before-parent-yield race.
  v_effective_state := CASE
    WHEN v_provider_call_state = 'in_flight' THEN 'provider_outcome_unknown'
    WHEN p_next_state = 'completed' AND EXISTS (
      SELECT 1 FROM public.agent_orchestration_nodes child
       WHERE child.parent_run_id = p_run_id
         AND child.state NOT IN ('completed','failed','cancelled','provider_outcome_unknown')
    ) THEN 'failed'
    WHEN p_next_state = 'waiting_for_children' AND NOT EXISTS (
      SELECT 1 FROM public.agent_orchestration_nodes child
       WHERE child.parent_run_id = p_run_id
         AND child.state NOT IN ('completed','failed','cancelled','provider_outcome_unknown')
    ) THEN 'queued'
    ELSE p_next_state
  END;
  v_finished := CASE WHEN v_effective_state IN ('completed','failed','cancelled','provider_outcome_unknown') THEN clock_timestamp() ELSE NULL END;

  UPDATE public.agent_orchestration_nodes
     SET state = v_effective_state,
         last_error_code = CASE
           WHEN v_effective_state = 'provider_outcome_unknown' THEN 'PROVIDER_OUTCOME_UNKNOWN'
           WHEN v_effective_state = 'failed' AND p_next_state = 'completed' THEN 'AGENT_CHILDREN_UNRESOLVED'
           WHEN p_error_code IS NULL THEN NULL
           ELSE left(p_error_code, 80)
         END,
         provider_call_state = CASE WHEN v_effective_state = 'provider_outcome_unknown' THEN 'unknown' ELSE provider_call_state END,
         finished_at = v_finished,
         lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
         lease_generation = lease_generation + 1,
         updated_at = clock_timestamp()
   WHERE run_id = p_run_id AND state = 'running'
     AND lease_owner = p_worker_id AND lease_token = p_lease_token
     AND lease_generation = p_lease_generation
     AND lease_expires_at > clock_timestamp()
     AND cancel_requested_at IS NULL
  RETURNING parent_run_id INTO v_parent_run_id;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 1 THEN RETURN false; END IF;

  -- A parent that fails, is cancelled, or becomes provider-unknown cannot
  -- leave descendants running outside the parent join. Fence the entire
  -- descendant subtree; in-flight provider calls remain unknown.
  IF v_effective_state IN ('failed','cancelled','provider_outcome_unknown') THEN
    WITH RECURSIVE descendants(run_id) AS (
      SELECT child.run_id
        FROM public.agent_orchestration_nodes child
       WHERE child.parent_run_id = p_run_id
      UNION ALL
      SELECT child.run_id
        FROM public.agent_orchestration_nodes child
        JOIN descendants parent ON child.parent_run_id = parent.run_id
    )
    UPDATE public.agent_orchestration_nodes node
       SET state = CASE WHEN node.provider_call_state = 'in_flight' THEN 'provider_outcome_unknown' ELSE 'cancelled' END,
           provider_call_state = CASE WHEN node.provider_call_state = 'in_flight' THEN 'unknown' ELSE node.provider_call_state END,
           last_error_code = CASE WHEN node.provider_call_state = 'in_flight' THEN 'PROVIDER_OUTCOME_UNKNOWN' ELSE 'AGENT_PARENT_TERMINAL' END,
           cancel_requested_at = COALESCE(node.cancel_requested_at, clock_timestamp()),
           finished_at = clock_timestamp(),
           lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
           lease_generation = node.lease_generation + 1,
           updated_at = clock_timestamp()
      FROM descendants
     WHERE node.run_id = descendants.run_id
       AND node.state IN ('queued','running','waiting_for_credentials','waiting_for_review','waiting_for_children');
  END IF;

  -- A child terminal transition wakes its parent only when all direct children
  -- are terminal. The parent snapshot still contains the pending delegate tool
  -- call; its next lease resolves that call against the completed child record.
  IF v_parent_run_id IS NOT NULL AND p_next_state IN ('completed','failed','cancelled','provider_outcome_unknown') THEN
    UPDATE public.agent_orchestration_nodes parent
       SET state = 'queued',
           finished_at = NULL,
           last_error_code = NULL,
           lease_generation = parent.lease_generation + 1,
           updated_at = clock_timestamp()
     WHERE parent.run_id = v_parent_run_id
       AND parent.state = 'waiting_for_children'
       AND (parent.deadline_at IS NULL OR parent.deadline_at > clock_timestamp())
       AND parent.cancel_requested_at IS NULL
       AND NOT EXISTS (
         SELECT 1
           FROM public.agent_orchestration_nodes child
          WHERE child.parent_run_id = parent.run_id
            AND child.state NOT IN ('completed','failed','cancelled','provider_outcome_unknown')
       );
  END IF;

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.request_agent_orchestration_cancel(
  p_run_id text, p_org_id text, p_user_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count integer;
  v_root_run_id text;
BEGIN
  -- Serialize cancellation against child insertion. The recursive tree query
  -- runs as a second statement after the root lock, so it sees any child that
  -- committed while cancellation was waiting for that lock.
  SELECT n.root_run_id INTO v_root_run_id
    FROM public.agent_orchestration_nodes n
   WHERE n.run_id = p_run_id AND n.org_id = p_org_id AND n.user_id = p_user_id;
  IF NOT FOUND THEN RETURN 0; END IF;
  PERFORM 1 FROM public.agent_orchestration_nodes
   WHERE run_id = v_root_run_id
   FOR UPDATE;

  WITH RECURSIVE root AS (
    SELECT v_root_run_id AS root_run_id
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
     AND n.state IN ('queued','running','waiting_for_credentials','waiting_for_review','waiting_for_children');
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- Read a direct child only while its parent lease is current. This prevents a
-- stale parent worker from consuming a child's result after lease replacement.
CREATE OR REPLACE FUNCTION public.read_agent_orchestration_child_node(
  p_parent_run_id text,
  p_child_run_id text,
  p_org_id text,
  p_user_id uuid,
  p_worker_id text,
  p_lease_token uuid,
  p_lease_generation bigint
)
RETURNS TABLE (
  run_id text, state text, snapshot_version integer,
  snapshot_ciphertext text, last_error_code text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.agent_orchestration_nodes parent
     JOIN public.agent_orchestration_nodes root ON root.run_id = parent.root_run_id
     WHERE parent.run_id = p_parent_run_id
       AND parent.org_id = p_org_id AND parent.user_id = p_user_id
       AND root.state IN ('running','waiting_for_children')
       AND root.deadline_at > clock_timestamp()
       AND root.cancel_requested_at IS NULL
       AND parent.deadline_at > clock_timestamp()
       AND parent.state = 'running'
       AND parent.lease_owner = p_worker_id
       AND parent.lease_token = p_lease_token
       AND parent.lease_generation = p_lease_generation
       AND parent.lease_expires_at > clock_timestamp()
       AND parent.cancel_requested_at IS NULL
  ) THEN
    RAISE EXCEPTION 'LEASE_FENCED' USING ERRCODE = '40001';
  END IF;

  RETURN QUERY
    SELECT child.run_id, child.state, child.snapshot_version,
           child.snapshot_ciphertext, child.last_error_code
      FROM public.agent_orchestration_nodes child
      JOIN public.agent_orchestration_nodes parent
        ON parent.run_id = child.parent_run_id
     WHERE child.run_id = p_child_run_id
       AND child.parent_run_id = p_parent_run_id
       AND child.root_run_id = parent.root_run_id
       AND child.org_id = p_org_id AND child.user_id = p_user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.read_agent_orchestration_child_node(text,text,text,uuid,text,uuid,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_agent_orchestration_child_node(text,text,text,uuid,text,uuid,bigint) TO service_role;


-- Child creation is fenced by the currently running parent lease. A stale
-- parent worker cannot add descendants after a replacement worker has claimed it.
CREATE OR REPLACE FUNCTION public.enqueue_agent_orchestration_child(
  p_run_id text,
  p_org_id text,
  p_user_id uuid,
  p_root_run_id text,
  p_parent_run_id text,
  p_depth integer,
  p_snapshot_version integer,
  p_snapshot_ciphertext text,
  p_deadline_at timestamptz,
  p_worker_id text,
  p_lease_token uuid,
  p_lease_generation bigint
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count integer;
  v_root public.agent_orchestration_nodes%ROWTYPE;
  v_parent public.agent_orchestration_nodes%ROWTYPE;
BEGIN
  IF p_depth NOT BETWEEN 1 AND 2 OR p_snapshot_version <> 1
     OR p_snapshot_ciphertext IS NULL OR octet_length(p_snapshot_ciphertext) > 2200000
     OR p_deadline_at IS NULL OR p_deadline_at <= clock_timestamp()
     OR p_worker_id IS NULL OR length(trim(p_worker_id)) = 0
     OR p_lease_token IS NULL OR p_lease_generation IS NULL THEN
    RAISE EXCEPTION 'INVALID_ORCHESTRATION_CHILD' USING ERRCODE = '22023';
  END IF;

  -- Same root-first lock order as cancellation and transitions. The lease is
  -- revalidated while holding the parent row lock, not before the INSERT.
  SELECT * INTO v_root
    FROM public.agent_orchestration_nodes root
   WHERE root.run_id = p_root_run_id
   FOR UPDATE;
  IF NOT FOUND OR v_root.org_id <> p_org_id OR v_root.user_id <> p_user_id
     OR v_root.depth <> 0 OR v_root.state NOT IN ('running','waiting_for_children')
     OR v_root.cancel_requested_at IS NOT NULL OR v_root.deadline_at IS NULL OR v_root.deadline_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'LEASE_FENCED' USING ERRCODE = '40001';
  END IF;

  SELECT * INTO v_parent
    FROM public.agent_orchestration_nodes parent
   WHERE parent.run_id = p_parent_run_id
   FOR UPDATE;
  IF NOT FOUND OR v_parent.root_run_id <> p_root_run_id
     OR v_parent.org_id <> p_org_id OR v_parent.user_id <> p_user_id
     OR v_parent.depth <> p_depth - 1 OR v_parent.deadline_at IS NULL OR p_deadline_at > v_parent.deadline_at
     OR v_parent.state <> 'running' OR v_parent.lease_owner IS DISTINCT FROM p_worker_id
     OR v_parent.lease_token IS DISTINCT FROM p_lease_token
     OR v_parent.lease_generation IS DISTINCT FROM p_lease_generation
     OR v_parent.lease_expires_at IS NULL OR v_parent.lease_expires_at <= clock_timestamp()
     OR v_parent.cancel_requested_at IS NOT NULL THEN
    RAISE EXCEPTION 'LEASE_FENCED' USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.agent_orchestration_nodes (
    run_id, org_id, user_id, root_run_id, parent_run_id, depth, deadline_at,
    state, snapshot_version, snapshot_ciphertext, checkpoint_seq, provider_call_state
  ) VALUES (
    p_run_id, p_org_id, p_user_id, p_root_run_id, p_parent_run_id, p_depth, p_deadline_at,
    'queued', p_snapshot_version, p_snapshot_ciphertext, 0, 'idle'
  );
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_agent_orchestration_child(text,text,uuid,text,text,integer,integer,text,timestamptz,text,uuid,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_agent_orchestration_child(text,text,uuid,text,text,integer,integer,text,timestamptz,text,uuid,bigint) TO service_role;


-- Reconciliation wakes parents in a separate root-ordered RPC after its
-- terminal-node updates have committed.
CREATE OR REPLACE FUNCTION public.validate_agent_orchestration_tree()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_parent public.agent_orchestration_nodes%ROWTYPE;
  v_root public.agent_orchestration_nodes%ROWTYPE;
  v_child_count integer;
  v_descendant_count integer;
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

  -- Lock root first. Cancellation takes the same lock before enumerating the
  -- tree, so a child either commits before cancellation sees the tree or is
  -- rejected after cancellation has fenced the root.
  SELECT * INTO v_root
    FROM public.agent_orchestration_nodes
   WHERE run_id = NEW.root_run_id
   FOR UPDATE;
  IF NOT FOUND OR v_root.depth <> 0 OR v_root.org_id <> NEW.org_id OR v_root.user_id <> NEW.user_id
     OR v_root.state NOT IN ('running','waiting_for_children')
     OR v_root.cancel_requested_at IS NOT NULL
     OR v_root.deadline_at IS NULL OR v_root.deadline_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'ORCHESTRATION_ROOT_SCOPE_MISMATCH' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_parent
    FROM public.agent_orchestration_nodes
   WHERE run_id = NEW.parent_run_id
   FOR KEY SHARE;
  IF NOT FOUND OR v_parent.org_id <> NEW.org_id OR v_parent.user_id <> NEW.user_id
     OR v_parent.root_run_id <> NEW.root_run_id OR NEW.depth <> v_parent.depth + 1
     OR v_parent.state <> 'running' OR v_parent.cancel_requested_at IS NOT NULL
     OR v_parent.deadline_at IS NULL OR NEW.deadline_at > v_parent.deadline_at THEN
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

DROP TRIGGER IF EXISTS agent_orchestration_child_terminal_wakeup ON public.agent_orchestration_nodes;
DROP FUNCTION IF EXISTS public.wake_agent_orchestration_parent_after_child_terminal();

REVOKE ALL ON FUNCTION public.wake_agent_orchestration_parent_after_child_terminal() FROM PUBLIC, anon, authenticated;


-- One idempotent, tenant-scoped tool-call ledger enforces the organization's
-- tool ceiling across the entire durable parent/child tree. A retry with the
-- same provider tool-call id does not consume a second slot.
CREATE TABLE IF NOT EXISTS public.agent_orchestration_tool_calls (
  root_run_id text NOT NULL REFERENCES public.agent_orchestration_nodes(run_id) ON DELETE CASCADE,
  run_id text NOT NULL REFERENCES public.agent_orchestration_nodes(run_id) ON DELETE CASCADE,
  org_id text NOT NULL,
  user_id uuid NOT NULL,
  tool_call_id text NOT NULL CHECK (length(tool_call_id) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (root_run_id, run_id, tool_call_id)
);

ALTER TABLE public.agent_orchestration_tool_calls ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agent_orchestration_tool_calls FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.agent_orchestration_tool_calls TO service_role;

CREATE OR REPLACE FUNCTION public.consume_agent_orchestration_tool_call(
  p_root_run_id text,
  p_run_id text,
  p_org_id text,
  p_user_id uuid,
  p_tool_call_id text,
  p_worker_id text,
  p_lease_token uuid,
  p_lease_generation bigint,
  p_max_tool_calls integer DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_root public.agent_orchestration_nodes%ROWTYPE;
  v_count integer;
BEGIN
  IF p_tool_call_id IS NULL OR length(p_tool_call_id) < 1 OR length(p_tool_call_id) > 200
     OR (p_max_tool_calls IS NOT NULL AND (p_max_tool_calls < 1 OR p_max_tool_calls > 140)) THEN
    RAISE EXCEPTION 'INVALID_TOOL_CALL_RESERVATION' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_root
    FROM public.agent_orchestration_nodes
   WHERE run_id = p_root_run_id AND root_run_id = p_root_run_id
     AND depth = 0 AND org_id = p_org_id AND user_id = p_user_id
     AND state IN ('running','waiting_for_children')
     AND deadline_at > clock_timestamp()
     AND cancel_requested_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORCHESTRATION_ROOT_SCOPE_MISMATCH' USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.agent_orchestration_nodes node
     WHERE node.run_id = p_run_id AND node.root_run_id = p_root_run_id
       AND node.org_id = p_org_id AND node.user_id = p_user_id
       AND node.state = 'running'
       AND node.lease_owner = p_worker_id
       AND node.lease_token = p_lease_token
       AND node.lease_generation = p_lease_generation
       AND node.lease_expires_at > clock_timestamp()
       AND node.deadline_at > clock_timestamp()
       AND node.cancel_requested_at IS NULL
  ) THEN
    RAISE EXCEPTION 'LEASE_FENCED' USING ERRCODE = '40001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.agent_orchestration_tool_calls
     WHERE root_run_id = p_root_run_id AND run_id = p_run_id AND tool_call_id = p_tool_call_id
  ) THEN
    RETURN true;
  END IF;

  SELECT count(*)::integer INTO v_count
    FROM public.agent_orchestration_tool_calls
   WHERE root_run_id = p_root_run_id;
  IF p_max_tool_calls IS NOT NULL AND v_count >= p_max_tool_calls THEN
    RETURN false;
  END IF;

  INSERT INTO public.agent_orchestration_tool_calls (
    root_run_id, run_id, org_id, user_id, tool_call_id
  ) VALUES (p_root_run_id, p_run_id, p_org_id, p_user_id, p_tool_call_id);
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_agent_orchestration_tool_call(text,text,text,uuid,text,text,uuid,bigint,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_agent_orchestration_tool_call(text,text,text,uuid,text,text,uuid,bigint,integer) TO service_role;


ALTER TABLE public.agent_orchestration_nodes
  ADD COLUMN IF NOT EXISTS audit_finalized_at timestamptz;

ALTER TABLE public.agent_orchestration_nodes
  ADD COLUMN IF NOT EXISTS deadline_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_agent_orchestration_deadline
  ON public.agent_orchestration_nodes(deadline_at)
  WHERE state IN ('queued','running','waiting_for_credentials','waiting_for_review','waiting_for_children');


-- Expire queued/waiting nodes as well as leased nodes. A parent deadline
-- expires its whole descendant subtree; only the deadline owner wakes its
-- parent, while descendants are terminally cancelled. In-flight provider calls
-- become uncertain and are never replayed.
CREATE OR REPLACE FUNCTION public.expire_agent_orchestration_deadlines(p_batch integer DEFAULT 100)
RETURNS TABLE(failed integer, unknown_outcomes integer, cancelled integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_batch IS NULL OR p_batch < 1 OR p_batch > 1000 THEN
    RAISE EXCEPTION 'INVALID_RECONCILIATION_BATCH' USING ERRCODE = '22023';
  END IF;

  -- Lock all affected roots in a stable order before any descendant row. This
  -- matches cancellation and transition lock order and avoids tree deadlocks.
  PERFORM root.run_id
    FROM public.agent_orchestration_nodes root
   WHERE root.depth = 0
     AND root.run_id IN (
       SELECT DISTINCT node.root_run_id
         FROM public.agent_orchestration_nodes node
        WHERE node.state IN ('queued','running','waiting_for_credentials','waiting_for_review','waiting_for_children')
          AND node.deadline_at IS NOT NULL
          AND node.deadline_at <= v_now
        ORDER BY node.root_run_id
        LIMIT p_batch
     )
   ORDER BY root.run_id
   FOR UPDATE;

  RETURN QUERY
  WITH RECURSIVE expired_nodes AS (
    SELECT node.run_id
      FROM public.agent_orchestration_nodes node
     WHERE node.state IN ('queued','running','waiting_for_credentials','waiting_for_review','waiting_for_children')
       AND node.deadline_at IS NOT NULL
       AND node.deadline_at <= v_now
     ORDER BY node.deadline_at, node.run_id
     LIMIT p_batch
  ),
  affected(run_id, deadline_owner) AS (
    SELECT run_id, true FROM expired_nodes
    UNION ALL
    SELECT child.run_id, false
      FROM public.agent_orchestration_nodes child
      JOIN affected parent ON child.parent_run_id = parent.run_id
     WHERE child.state IN ('queued','running','waiting_for_credentials','waiting_for_review','waiting_for_children')
  ),
  unique_affected AS (
    SELECT run_id, bool_or(deadline_owner) AS deadline_owner
      FROM affected
     GROUP BY run_id
  ),
  updated AS (
    UPDATE public.agent_orchestration_nodes node
       SET state = CASE
             WHEN node.provider_call_state = 'in_flight' THEN 'provider_outcome_unknown'
             WHEN node.cancel_requested_at IS NOT NULL THEN 'cancelled'
             WHEN affected.deadline_owner THEN 'failed'
             ELSE 'cancelled'
           END,
           last_error_code = CASE
             WHEN node.provider_call_state = 'in_flight' THEN 'PROVIDER_OUTCOME_UNKNOWN'
             WHEN node.cancel_requested_at IS NOT NULL THEN 'AGENT_CANCELLED'
             WHEN affected.deadline_owner THEN 'AGENT_DEADLINE'
             ELSE 'AGENT_PARENT_DEADLINE'
           END,
           provider_call_state = CASE WHEN node.provider_call_state = 'in_flight' THEN 'unknown' ELSE node.provider_call_state END,
           cancel_requested_at = CASE
             WHEN affected.deadline_owner AND node.cancel_requested_at IS NULL THEN NULL
             ELSE COALESCE(node.cancel_requested_at, v_now)
           END,
           finished_at = v_now,
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           lease_generation = node.lease_generation + 1,
           updated_at = v_now
      FROM unique_affected affected
     WHERE node.run_id = affected.run_id
       AND node.state IN ('queued','running','waiting_for_credentials','waiting_for_review','waiting_for_children')
    RETURNING node.state
  )
  SELECT
    count(*) FILTER (WHERE state = 'failed')::integer,
    count(*) FILTER (WHERE state = 'provider_outcome_unknown')::integer,
    count(*) FILTER (WHERE state = 'cancelled')::integer
  FROM updated;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_agent_orchestration_deadlines(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_agent_orchestration_deadlines(integer) TO service_role;


-- Wake parents in a separate transaction after reconciliation/deadline expiry.
-- This avoids child-row -> root-row lock inversion with tree cancellation.
CREATE OR REPLACE FUNCTION public.wake_waiting_agent_orchestration_parents(p_limit integer DEFAULT 1000)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $
DECLARE v_count integer;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'INVALID_WAKE_BATCH' USING ERRCODE = '22023';
  END IF;
  WITH ready AS (
    SELECT parent.run_id
      FROM public.agent_orchestration_nodes parent
     WHERE parent.state = 'waiting_for_children'
       AND parent.cancel_requested_at IS NULL
       AND (parent.deadline_at IS NULL OR parent.deadline_at > clock_timestamp())
       AND NOT EXISTS (
         SELECT 1 FROM public.agent_orchestration_nodes child
          WHERE child.parent_run_id = parent.run_id
            AND child.state NOT IN ('completed','failed','cancelled','provider_outcome_unknown')
       )
     ORDER BY parent.updated_at, parent.run_id
     LIMIT p_limit
     FOR UPDATE SKIP LOCKED
  ), changed AS (
    UPDATE public.agent_orchestration_nodes parent
       SET state = 'queued',
           finished_at = NULL,
           last_error_code = NULL,
           lease_generation = parent.lease_generation + 1,
           updated_at = clock_timestamp()
      FROM ready
     WHERE parent.run_id = ready.run_id
    RETURNING parent.run_id
  )
  SELECT count(*)::integer INTO v_count FROM changed;
  RETURN v_count;
END;
$;

REVOKE ALL ON FUNCTION public.wake_waiting_agent_orchestration_parents(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wake_waiting_agent_orchestration_parents(integer) TO service_role;


-- Replace the lease sweeper with a root-first lock order. This serializes
-- reconciliation with cancellation, child insertion and normal transitions.
CREATE OR REPLACE FUNCTION public.reconcile_agent_orchestration_leases(p_limit integer DEFAULT 100)
RETURNS TABLE(requeued integer, unknown_outcomes integer, cancelled integer, failed integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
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

  WITH stale AS (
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
