-- Phase 3 recovery: runs whose process died (deploy, crash, host restart) never reach their "finished" write,
-- so they would show as running forever. This sweep closes them as failed with a clear code, and removes
-- task boards nobody has touched for a while. Metadata only. Safe to run from several workers at once.
--
-- It never touches budget reservations: an interrupted run keeps its reservation (fail closed), exactly like
-- any other failed run. If the original process does finish later, its own finish write overwrites this one.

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
  v_runs integer; v_actions integer; v_delegations integer; v_tasks integer;
BEGIN
  WITH due AS (
    SELECT id FROM public.agent_runs WHERE status = 'running' AND started_at < v_run_cutoff
    ORDER BY started_at LIMIT v_limit FOR UPDATE SKIP LOCKED
  ), done AS (
    UPDATE public.agent_runs r SET status = 'failed', error_code = 'RUN_INTERRUPTED', finished_at = v_now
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
    UPDATE public.agent_delegation_runs d SET status = 'failed', error_code = 'RUN_INTERRUPTED', finished_at = v_now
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
COMMENT ON FUNCTION public.sweep_agent_run_state(integer, integer, integer) IS 'Closes agent runs/tool actions/delegations left running by a dead process and removes idle task boards. service_role only.';
