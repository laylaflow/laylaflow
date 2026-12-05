-- Execution breakpoints: a debug run pauses transactionally before a step
-- starts, the user inspects the state and releases the run, and the engine
-- re-runs the step from the durable checkpoints. Mirrors the durable-delay
-- pause guards (0112) without a resume_at: only a user continues a breakpoint.
--
-- The pause strips the breakpoint from the execution's workflow_definition
-- snapshot for that node, so "continue" cannot loop: the released run walks
-- straight through the step it was parked at. The draft keeps its breakpoint
-- for the next debug run. The paused node row stays 'waiting' until release;
-- the release settles it to 'error' with BREAKPOINT_RESUMED — a row the
-- engine's checkpoint replay ignores (only success/skipped replay), so the
-- step executes fresh after the resume.
--
-- Human approvals keep their own pause/resume path (0032). The sweep workers
-- only touch wait_kind 'delay' and 'iterator' rows; a breakpoint wait is
-- never auto-resumed.

comment on column public.executions.wait_kind is
  'What a waiting execution waits for: ''delay'' for a durable delay step, ''iterator'' for a durable loop slice, ''breakpoint'' for a debug-run pause; null for human approvals and non-waiting rows.';

create or replace function public.pause_execution_for_breakpoint(
  p_execution_id text,
  p_node_execution_id text,
  p_node_id text,
  p_node_type text,
  p_node_input jsonb,
  p_org_id text,
  p_worker_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  execution_row public.executions%rowtype;
  project_org_id text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;

  select * into execution_row
  from public.executions
  where id = p_execution_id
  for update;

  if not found then return jsonb_build_object('error', 'execution_not_found'); end if;
  if execution_row.status <> 'running'
     or execution_row.current_node_id is distinct from p_node_id
     or (p_worker_id is not null and execution_row.worker_lease_id is distinct from p_worker_id) then
    return jsonb_build_object('error', 'execution_lease_lost');
  end if;

  select org_id into project_org_id from public.projects where id = execution_row.project_id;
  if project_org_id is null or project_org_id <> p_org_id then
    return jsonb_build_object('error', 'organization_scope_mismatch');
  end if;

  insert into public.node_executions(
    id, execution_id, node_id, node_type, status, input, output,
    started_at, retry_count, max_retries, worker_lease_id
  ) values (
    p_node_execution_id, p_execution_id, p_node_id, coalesce(p_node_type, 'unknown'), 'waiting',
    coalesce(p_node_input, '{}'::jsonb), '{}'::jsonb, now(), 0, 0, p_worker_id
  );

  -- Release-proof: remove the breakpoint from this node in the run's snapshot
  -- so the resumed attempt cannot pause here again. Purely local to the
  -- snapshot — the saved draft keeps its breakpoint.
  update public.executions
  set status = 'waiting', resume_token = gen_random_uuid()::text,
      wait_kind = 'breakpoint', resume_at = null,
      worker_lease_id = null, worker_heartbeat_at = null,
      workflow_definition = case
        when jsonb_typeof(workflow_definition -> 'nodes') <> 'array' then workflow_definition
        else jsonb_set(
          workflow_definition,
          '{nodes}',
          (
            select coalesce(jsonb_agg(transformed), '[]'::jsonb)
            from jsonb_array_elements(workflow_definition -> 'nodes') as raw_node
            cross join lateral (
              select case
                when raw_node->>'id' = p_node_id and (raw_node->'data') ? 'breakpoint'
                  then jsonb_set(raw_node, '{data}', (raw_node->'data') - 'breakpoint')
                else raw_node
              end as transformed
            ) stripped
          )
        )
      end,
      updated_at = now()
  where id = p_execution_id;

  return jsonb_build_object(
    'wait', jsonb_build_object(
      'execution_id', p_execution_id, 'node_id', p_node_id,
      'wait_kind', 'breakpoint'
    )
  );
end;
$$;

create or replace function public.resume_execution_from_breakpoint(
  p_execution_id text,
  p_node_id text,
  p_org_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  execution_row public.executions%rowtype;
  project_org_id text;
  node_row public.node_executions%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;

  select * into execution_row
  from public.executions
  where id = p_execution_id
  for update;

  if not found then return jsonb_build_object('error', 'execution_not_found'); end if;
  if execution_row.status <> 'waiting'
     or execution_row.wait_kind is distinct from 'breakpoint'
     or execution_row.current_node_id is distinct from p_node_id then
    return jsonb_build_object('error', 'execution_not_waiting');
  end if;

  select org_id into project_org_id from public.projects where id = execution_row.project_id;
  if project_org_id is null or project_org_id <> p_org_id then
    return jsonb_build_object('error', 'organization_scope_mismatch');
  end if;

  select * into node_row
  from public.node_executions
  where execution_id = p_execution_id
    and node_id = p_node_id and status = 'waiting'
  order by created_at desc
  limit 1
  for update;
  if not found then return jsonb_build_object('error', 'breakpoint_node_not_waiting'); end if;

  -- The pause attempt is over. Settling to 'error' keeps the record honest
  -- (the step did not run during the pause) while checkpoint replay ignores
  -- it, so the released run executes the step fresh.
  update public.node_executions
  set status = 'error',
      error = jsonb_build_object(
        'message', 'The debug run was paused at this breakpoint and continued by a user; the step runs again after the release.',
        'code', 'BREAKPOINT_RESUMED',
        'retryable', false
      ),
      finished_at = now(),
      duration_ms = greatest(0, (extract(epoch from (now() - coalesce(node_row.started_at, now()))) * 1000)::bigint)
  where id = node_row.id;

  update public.executions
  set status = 'pending',
      wait_kind = null, resume_at = null, resume_token = null,
      current_node_id = null, worker_lease_id = null, worker_heartbeat_at = null,
      error = null, finished_at = null, updated_at = now()
  where id = p_execution_id;

  return jsonb_build_object(
    'execution', jsonb_build_object(
      'id', execution_row.id, 'workflow_id', execution_row.workflow_id,
      'project_id', execution_row.project_id, 'created_by', execution_row.created_by,
      'triggered_by', execution_row.triggered_by, 'trigger_data', execution_row.trigger_data,
      'timeout_ms', execution_row.timeout_ms
    ),
    'should_resume', true
  );
end;
$$;

revoke all on function public.pause_execution_for_breakpoint(text,text,text,text,jsonb,text,uuid) from public, anon, authenticated;
grant execute on function public.pause_execution_for_breakpoint(text,text,text,text,jsonb,text,uuid) to service_role;
revoke all on function public.resume_execution_from_breakpoint(text,text,text) from public, anon, authenticated;
grant execute on function public.resume_execution_from_breakpoint(text,text,text) to service_role;
