-- Decision trail gaps (Phase 3): (1) sub-agent runs had no trail, and (2) runs the sweep closed as interrupted
-- had none either, so for exactly the runs people most want to understand there was nothing to read.
--
-- 1. agent_delegation_runs gets the same bounded, secret-free `trace` as agent_runs (0084): tool names, argument
--    NAMES, outcome classes, sizes, stop reason, uncertainty flags. Never prompts, model text, arguments or results.
-- 2. sweep_agent_run_state (0081) now stamps an honest trail on a run or sub-agent it closes: stop reason
--    "interrupted" and the flags "steps_lost" and "no_answer", with no steps, because the process that knew them is
--    gone. It only fills an EMPTY trail, so a trail written by a process that did finish is never replaced.
-- Everything else in the sweep is unchanged.

ALTER TABLE public.agent_delegation_runs ADD COLUMN IF NOT EXISTS trace jsonb;
ALTER TABLE public.agent_delegation_runs DROP CONSTRAINT IF EXISTS agent_delegation_runs_trace_shape;
ALTER TABLE public.agent_delegation_runs ADD CONSTRAINT agent_delegation_runs_trace_shape CHECK (
  trace IS NULL OR (
    jsonb_typeof(trace) = 'object'
    AND trace ? 'version' AND trace ? 'steps' AND trace ? 'stopReason'
    AND jsonb_typeof(trace->'steps') = 'array'
    AND jsonb_array_length(trace->'steps') <= 40
    AND jsonb_typeof(trace->'stopReason') = 'string'
    AND pg_column_size(trace) <= 16384
  )
);
COMMENT ON COLUMN public.agent_delegation_runs.trace IS 'Bounded, secret-free decision trail of the child run (same shape as agent_runs.trace). Never prompts, model text, arguments or results.';

CREATE OR REPLACE FUNCTION public.sweep_agent_run_state(
  p_stale_minutes integer DEFAULT 60,
  p_board_retention_days integer DEFAULT 7,
  p_limit integer DEFAULT 500
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_now timestamptz := now();
  v_limit integer := greatest(1, least(coalesce(p_limit, 500), 5000));
  -- Never sweep anything younger than 10 minutes, whatever the caller asks for.
  v_run_cutoff timestamptz := v_now - make_interval(mins => greatest(10, coalesce(p_stale_minutes, 60)));
  v_board_cutoff timestamptz := v_now - make_interval(days => greatest(1, coalesce(p_board_retention_days, 7)));
  v_interrupted jsonb := '{"version":1,"steps":[],"droppedSteps":0,"stopReason":"interrupted","uncertainty":["steps_lost","no_answer"]}'::jsonb;
  v_runs integer; v_actions integer; v_delegations integer; v_tasks integer;
BEGIN
  WITH due AS (
    SELECT id FROM public.agent_runs WHERE status = 'running' AND started_at < v_run_cutoff
    ORDER BY started_at LIMIT v_limit FOR UPDATE SKIP LOCKED
  ), done AS (
    UPDATE public.agent_runs r SET status = 'failed', error_code = 'RUN_INTERRUPTED', finished_at = v_now, trace = coalesce(r.trace, v_interrupted)
    FROM due WHERE r.id = due.id RETURNING r.id
  ) SELECT count(*) INTO v_runs FROM done;

  WITH due AS (
    SELECT id FROM public.agent_tool_actions WHERE status = 'running' AND started_at < v_run_cutoff
    ORDER BY started_at LIMIT v_limit FOR UPDATE SKIP LOCKED
  ), done AS (
    UPDATE public.agent_tool_actions a SET status = 'failed', error_code = 'RUN_INTERRUPTED', finished_at = v_now
    FROM due WHERE a.id = due.id RETURNING a.id
  ) SELECT count(*) INTO v_actions FROM done;

  WITH due AS (
    SELECT child_run_id FROM public.agent_delegation_runs WHERE status = 'running' AND started_at < v_run_cutoff
    ORDER BY started_at LIMIT v_limit FOR UPDATE SKIP LOCKED
  ), done AS (
    UPDATE public.agent_delegation_runs d SET status = 'failed', error_code = 'RUN_INTERRUPTED', finished_at = v_now, trace = coalesce(d.trace, v_interrupted)
    FROM due WHERE d.child_run_id = due.child_run_id RETURNING d.child_run_id
  ) SELECT count(*) INTO v_delegations FROM done;

  -- A board is removed only when NO task on it was touched since the cutoff.
  WITH stale AS (
    SELECT org_id, root_run_id FROM public.agent_board_tasks
    GROUP BY org_id, root_run_id HAVING max(updated_at) < v_board_cutoff LIMIT v_limit
  ), gone AS (
    DELETE FROM public.agent_board_tasks t USING stale s
    WHERE t.org_id = s.org_id AND t.root_run_id = s.root_run_id RETURNING 1
  ) SELECT count(*) INTO v_tasks FROM gone;

  RETURN jsonb_build_object('runs', v_runs, 'actions', v_actions, 'delegations', v_delegations, 'boardTasks', v_tasks);
END $$;

REVOKE ALL ON FUNCTION public.sweep_agent_run_state(integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sweep_agent_run_state(integer, integer, integer) TO service_role;
