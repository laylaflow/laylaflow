-- Revalidate approval authority inside the same transaction that resolves the approval.
-- FOR SHARE serializes this decision against concurrent membership revocation/role changes.
-- The service-role-only RPC must not trust an actor UUID supplied by its caller.

create or replace function public.resolve_human_approval(
  p_approval_id text,
  p_org_id text,
  p_approver_id uuid,
  p_status text,
  p_response_data jsonb,
  p_max_iterations integer default null,
  p_allow_rejected_loop boolean default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  approval_row public.human_approvals%rowtype;
  execution_row public.executions%rowtype;
  node_row public.node_executions%rowtype;
  approver_role text;
  is_social_handoff boolean := false;
  approval_output jsonb;
  next_context jsonb;
  project_org_id text;
  current_iteration integer;
  next_iteration integer;
  loop_resume boolean := false;
  now_at timestamptz := now();
  self_flag boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  if p_approver_id is null then
    return jsonb_build_object('error', 'approver_not_authorized');
  end if;
  if p_status is null or p_status not in ('approved', 'rejected', 'needs_review') then
    return jsonb_build_object('error', 'invalid_status');
  end if;
  if pg_column_size(coalesce(p_response_data, '{}'::jsonb)) > 16384 then
    return jsonb_build_object('error', 'response_too_large');
  end if;

  select * into approval_row
  from public.human_approvals
  where id = p_approval_id and org_id = p_org_id
  for update;
  if not found then return jsonb_build_object('error', 'approval_not_found'); end if;
  if approval_row.status <> 'pending' then
    return jsonb_build_object('error', 'approval_not_pending', 'status', approval_row.status);
  end if;
  if approval_row.expires_at is not null and approval_row.expires_at <= now_at then
    update public.human_approvals
    set status = 'expired', resolved_at = now_at, updated_at = now_at
    where id = approval_row.id;
    update public.node_executions
    set status = 'error',
        error = jsonb_build_object('message', 'Human approval expired before a decision was recorded', 'code', 'APPROVAL_EXPIRED', 'retryable', false),
        finished_at = now_at
    where execution_id = approval_row.execution_id
      and node_id = approval_row.node_id and status = 'waiting';
    update public.executions
    set status = 'cancelled', resume_token = null,
        error = jsonb_build_object('message', 'Workflow stopped because its human approval expired', 'code', 'APPROVAL_EXPIRED', 'retryable', false),
        finished_at = now_at,
        duration_ms = greatest(0, (extract(epoch from (now_at - coalesce(started_at, now_at))) * 1000)::bigint),
        worker_lease_id = null, worker_heartbeat_at = null, updated_at = now_at
    where id = approval_row.execution_id and status = 'waiting'
      and current_node_id = approval_row.node_id;
    return jsonb_build_object('error', 'approval_expired');
  end if;

  -- Lock the live membership row until this transaction commits. A concurrent
  -- role change or revocation must wait; if it committed first, this query finds
  -- no eligible row and the decision is denied.
  select m.role into approver_role
  from public.organization_members m
  where m.org_id = p_org_id
    and m.user_id = p_approver_id
    and m.status = 'active'
  for share;
  if not found then
    return jsonb_build_object('error', 'approver_not_authorized');
  end if;

  is_social_handoff :=
    coalesce(approval_row.request_data -> 'manual_handoff' ->> 'type', '') = 'social';
  if is_social_handoff then
    if approver_role not in ('owner', 'admin', 'member') then
      return jsonb_build_object('error', 'approver_not_authorized');
    end if;
  elsif approver_role not in ('owner', 'admin') then
    return jsonb_build_object('error', 'approver_not_authorized');
  end if;

  -- Different-reviewer rule: the starter cannot approve unless no other active
  -- owner/admin exists. Rejecting and Needs Review remain available.
  if p_status = 'approved' and approval_row.requested_by is not null and approval_row.requested_by = p_approver_id then
    -- Lock the other eligible reviewer too, so a concurrent demotion/removal
    -- cannot race the sole-reviewer exception decision.
    perform 1
    from public.organization_members m
    where m.org_id = p_org_id and m.status = 'active'
      and m.role in ('owner', 'admin') and m.user_id <> p_approver_id
    limit 1
    for share;
    if found then
      return jsonb_build_object('error', 'different_reviewer_required');
    end if;
    self_flag := true;
  end if;

  select * into execution_row
  from public.executions
  where id = approval_row.execution_id
  for update;
  if not found or execution_row.status <> 'waiting'
     or execution_row.current_node_id is distinct from approval_row.node_id then
    return jsonb_build_object('error', 'execution_not_waiting');
  end if;

  select p.org_id into project_org_id
  from public.projects p
  where p.id = execution_row.project_id;
  if project_org_id is null or project_org_id <> p_org_id then
    return jsonb_build_object('error', 'organization_scope_mismatch');
  end if;

  select * into node_row
  from public.node_executions
  where execution_id = approval_row.execution_id
    and node_id = approval_row.node_id and status = 'waiting'
  order by created_at desc
  limit 1
  for update;
  if not found then return jsonb_build_object('error', 'approval_node_not_waiting'); end if;

  current_iteration := coalesce(
    (execution_row.context -> '__laylaflow_loops' ->> approval_row.node_id)::integer,
    0
  );
  if p_status = 'rejected' and p_allow_rejected_loop is true then
    next_iteration := current_iteration + 1;
    loop_resume := next_iteration <= coalesce(p_max_iterations, 3);
  else
    next_iteration := current_iteration;
  end if;

  approval_output := jsonb_build_object(
    'status', p_status,
    'response', coalesce(p_response_data, '{}'::jsonb)
      || jsonb_build_object('decision', p_status)
      || jsonb_build_object('feedback', coalesce(p_response_data ->> 'feedback', ''))
      || jsonb_build_object('iteration', next_iteration)
  );
  next_context := coalesce(execution_row.context, '{}'::jsonb)
    || jsonb_build_object(approval_row.node_id, approval_output)
    || approval_output;
  if loop_resume then
    next_context := next_context
      || jsonb_build_object('__laylaflow_loops',
        coalesce(execution_row.context -> '__laylaflow_loops', '{}'::jsonb)
        || jsonb_build_object(approval_row.node_id, next_iteration));
  end if;
  if pg_column_size(next_context) > 4194304 then
    return jsonb_build_object('error', 'execution_context_too_large');
  end if;

  update public.human_approvals
  set status = p_status, response_data = coalesce(p_response_data, '{}'::jsonb),
      approver_id = p_approver_id, self_approved = self_flag, resolved_at = now_at, updated_at = now_at
  where id = approval_row.id
  returning * into approval_row;

  update public.node_executions
  set status = 'success', output = approval_output, error = null,
      finished_at = now_at,
      duration_ms = greatest(0, (extract(epoch from (now_at - coalesce(node_row.started_at, now_at))) * 1000)::bigint)
  where id = node_row.id;

  if p_status in ('approved', 'needs_review') or loop_resume then
    update public.executions
    set status = 'pending', context = next_context, resume_token = null,
        current_node_id = null, worker_lease_id = null, worker_heartbeat_at = null,
        error = null, finished_at = null, updated_at = now_at
    where id = execution_row.id;
  else
    update public.executions
    set status = 'cancelled', context = next_context, resume_token = null,
        current_node_id = approval_row.node_id, worker_lease_id = null, worker_heartbeat_at = null,
        error = jsonb_build_object(
          'message', 'Workflow stopped because the human approval was rejected',
          'code', 'APPROVAL_REJECTED', 'retryable', false
        ),
        finished_at = now_at,
        duration_ms = greatest(0, (extract(epoch from (now_at - coalesce(execution_row.started_at, now_at))) * 1000)::bigint),
        updated_at = now_at
    where id = execution_row.id;
  end if;

  return jsonb_build_object(
    'approval', to_jsonb(approval_row),
    'execution', jsonb_build_object('id', execution_row.id, 'workflow_id', execution_row.workflow_id,
      'project_id', execution_row.project_id, 'created_by', execution_row.created_by,
      'triggered_by', execution_row.triggered_by, 'trigger_data', execution_row.trigger_data),
    'should_resume', p_status in ('approved', 'needs_review') or loop_resume
  );
end;
$$;

-- Migration 0032 installed a five-argument overload. Remove it explicitly:
-- PostgREST would otherwise resolve ordinary five-argument calls to that exact
-- signature instead of the hardened seven-argument function with defaults.
drop function if exists public.resolve_human_approval(text, text, uuid, text, jsonb);

revoke all on function public.resolve_human_approval(text, text, uuid, text, jsonb, integer, boolean) from public, anon, authenticated;
grant execute on function public.resolve_human_approval(text, text, uuid, text, jsonb, integer, boolean) to service_role;
