-- Publish an independent Virtual Office workflow and replace its schedules in
-- one database transaction. The worker can never observe an active workflow
-- with only a partially installed set of schedules.
CREATE OR REPLACE FUNCTION public.publish_virtual_office_workflow(
  p_workflow_id text,
  p_org_id text,
  p_expected_version integer,
  p_actor_user_id uuid,
  p_schedules jsonb
) RETURNS SETOF public.virtual_office_workflows
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_workflow public.virtual_office_workflows%ROWTYPE;
  v_item jsonb;
  v_schedule_id text;
  v_node_id text;
  v_cron text;
  v_timezone text;
  v_next_run_at timestamptz;
BEGIN
  IF p_workflow_id IS NULL OR p_org_id IS NULL OR p_actor_user_id IS NULL
     OR p_expected_version IS NULL OR p_expected_version < 1
     OR jsonb_typeof(p_schedules) <> 'array'
     OR pg_column_size(p_schedules) > 32768
     OR jsonb_array_length(p_schedules) > 20 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  UPDATE public.virtual_office_workflows
  SET status = 'active', updated_by = p_actor_user_id, updated_at = now()
  WHERE id = p_workflow_id
    AND org_id = p_org_id
    AND version = p_expected_version
  RETURNING * INTO v_workflow;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.virtual_office_schedules
  SET enabled = false, updated_at = now()
  WHERE org_id = p_org_id AND workflow_id = p_workflow_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_schedules)
  LOOP
    v_schedule_id := v_item->>'id';
    v_node_id := v_item->>'nodeId';
    v_cron := v_item->>'cronExpression';
    v_timezone := v_item->>'timezone';
    v_next_run_at := (v_item->>'nextRunAt')::timestamptz;

    IF v_schedule_id IS NULL OR v_node_id IS NULL OR v_cron IS NULL OR v_timezone IS NULL
       OR length(v_schedule_id) > 100 OR length(v_node_id) > 80
       OR length(v_cron) NOT BETWEEN 5 AND 120 OR length(v_timezone) NOT BETWEEN 1 AND 80
       OR v_next_run_at IS NULL THEN
      RAISE EXCEPTION 'INVALID_SCHEDULE' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.virtual_office_schedules (
      id, org_id, workflow_id, node_id, cron_expression, timezone, enabled, next_run_at
    ) VALUES (
      v_schedule_id, p_org_id, p_workflow_id, v_node_id, v_cron, v_timezone, true, v_next_run_at
    )
    ON CONFLICT (workflow_id, node_id) DO UPDATE
      SET cron_expression = EXCLUDED.cron_expression,
          timezone = EXCLUDED.timezone,
          enabled = true,
          next_run_at = EXCLUDED.next_run_at,
          updated_at = now();
  END LOOP;

  RETURN QUERY SELECT * FROM public.virtual_office_workflows WHERE id = p_workflow_id;
END;
$$;

REVOKE ALL ON FUNCTION public.publish_virtual_office_workflow(text,text,integer,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_virtual_office_workflow(text,text,integer,uuid,jsonb) TO service_role;
