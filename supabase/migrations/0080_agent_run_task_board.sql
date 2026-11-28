-- Phase 3: shared task board for one multi-agent run tree.
-- A board belongs to exactly one (organization, root run). Agents in that tree reach it only through
-- server-built tools that are bound to those two values, so a model cannot name another organization's
-- or another run's board. Service role only. Holds short bounded text written by agents: treat it as
-- untrusted data when it is read back.

CREATE TABLE IF NOT EXISTS public.agent_board_tasks (
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  root_run_id text NOT NULL,
  seq integer NOT NULL,
  title text NOT NULL,
  details text,
  status text NOT NULL DEFAULT 'todo',
  creator_run_id text NOT NULL,
  owner_run_id text,
  result text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, root_run_id, seq),
  CONSTRAINT agent_board_tasks_status_valid CHECK (status IN ('todo', 'in_progress', 'done', 'blocked')),
  CONSTRAINT agent_board_tasks_title_bounded CHECK (char_length(title) BETWEEN 1 AND 200),
  CONSTRAINT agent_board_tasks_details_bounded CHECK (details IS NULL OR char_length(details) <= 1000),
  CONSTRAINT agent_board_tasks_result_bounded CHECK (result IS NULL OR char_length(result) <= 1000),
  CONSTRAINT agent_board_tasks_seq_positive CHECK (seq >= 1)
);
CREATE INDEX IF NOT EXISTS agent_board_tasks_created_idx ON public.agent_board_tasks (created_at);

ALTER TABLE public.agent_board_tasks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agent_board_tasks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.agent_board_tasks TO service_role;
COMMENT ON TABLE public.agent_board_tasks IS 'Shared task board for one multi-agent run tree (org + root run). Untrusted agent-written text.';

-- All three writers take one advisory lock per board, so caps and ownership rules hold under concurrency.
CREATE OR REPLACE FUNCTION public.agent_board_add_task(
  p_org_id text, p_root_run_id text, p_creator text, p_title text, p_details text, p_max_total integer, p_max_per_agent integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_total integer; v_mine integer; v_seq integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org_id || ':' || p_root_run_id, 0));
  SELECT count(*), count(*) FILTER (WHERE creator_run_id = p_creator) INTO v_total, v_mine
    FROM public.agent_board_tasks WHERE org_id = p_org_id AND root_run_id = p_root_run_id;
  IF v_total >= p_max_total THEN RETURN jsonb_build_object('ok', false, 'reason', 'TOTAL_CAP'); END IF;
  IF v_mine >= p_max_per_agent THEN RETURN jsonb_build_object('ok', false, 'reason', 'AGENT_CAP'); END IF;
  SELECT coalesce(max(seq), 0) + 1 INTO v_seq FROM public.agent_board_tasks WHERE org_id = p_org_id AND root_run_id = p_root_run_id;
  INSERT INTO public.agent_board_tasks (org_id, root_run_id, seq, title, details, creator_run_id)
    VALUES (p_org_id, p_root_run_id, v_seq, p_title, p_details, p_creator);
  RETURN jsonb_build_object('ok', true, 'seq', v_seq);
END $$;

CREATE OR REPLACE FUNCTION public.agent_board_claim_task(
  p_org_id text, p_root_run_id text, p_actor text, p_seq integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_row public.agent_board_tasks;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org_id || ':' || p_root_run_id, 0));
  SELECT * INTO v_row FROM public.agent_board_tasks WHERE org_id = p_org_id AND root_run_id = p_root_run_id AND seq = p_seq;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'NOT_FOUND'); END IF;
  IF v_row.owner_run_id IS NOT NULL OR v_row.status <> 'todo' THEN RETURN jsonb_build_object('ok', false, 'reason', 'NOT_CLAIMABLE'); END IF;
  UPDATE public.agent_board_tasks SET owner_run_id = p_actor, status = 'in_progress', updated_at = now()
    WHERE org_id = p_org_id AND root_run_id = p_root_run_id AND seq = p_seq;
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.agent_board_update_task(
  p_org_id text, p_root_run_id text, p_actor text, p_coordinator boolean, p_seq integer, p_status text, p_result text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_row public.agent_board_tasks;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org_id || ':' || p_root_run_id, 0));
  SELECT * INTO v_row FROM public.agent_board_tasks WHERE org_id = p_org_id AND root_run_id = p_root_run_id AND seq = p_seq;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'NOT_FOUND'); END IF;
  -- Plain "owner = actor" is NULL (not false) for an unclaimed task, and NOT NULL is NULL, so the check
  -- below is written to always yield true or false.
  IF NOT (p_coordinator
          OR (v_row.owner_run_id IS NOT NULL AND v_row.owner_run_id = p_actor)
          OR (v_row.owner_run_id IS NULL AND v_row.creator_run_id = p_actor)) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'FORBIDDEN');
  END IF;
  IF v_row.status = 'done' AND NOT p_coordinator THEN RETURN jsonb_build_object('ok', false, 'reason', 'LOCKED'); END IF;
  UPDATE public.agent_board_tasks SET status = p_status, result = coalesce(p_result, result), updated_at = now()
    WHERE org_id = p_org_id AND root_run_id = p_root_run_id AND seq = p_seq;
  RETURN jsonb_build_object('ok', true);
END $$;

REVOKE ALL ON FUNCTION public.agent_board_add_task(text, text, text, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.agent_board_claim_task(text, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.agent_board_update_task(text, text, text, boolean, integer, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agent_board_add_task(text, text, text, text, text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.agent_board_claim_task(text, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.agent_board_update_task(text, text, text, boolean, integer, text, text) TO service_role;
