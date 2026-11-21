-- Durable delays (Phase 2 work package 2.2): "Persist wait states and resume
-- tokens/checkpoints so worker restarts do not lose progress."
--
-- Until now a delay step slept in-process (bounded at five minutes) while
-- holding its worker lease: a worker restart re-slept the whole delay and the
-- wait was invisible to recovery. Delays longer than the engine's in-process
-- threshold now pause the execution transactionally — status 'waiting' with
-- wait_kind 'delay' and a resume_at timestamp, lease released, resume_token
-- issued — and a worker sweep flips due waits back to 'pending'. The wait
-- node's checkpoint row is completed with its recorded output, so checkpoint
-- replay skips it exactly like any other completed step.
--
-- Human approvals keep their own pause/resume path (0032); they do not use
-- wait_kind/resume_at.

alter table public.executions
  add column if not exists wait_kind text,
  add column if not exists resume_at timestamptz;

comment on column public.executions.wait_kind is 'What a waiting execution waits for: ''delay'' for a durable delay step; null for human approvals and non-waiting rows.';
comment on column public.executions.resume_at is 'When a durable delay wait becomes due; null for human approvals and non-waiting rows.';

create index if not exists executions_due_delay_waits_idx
  on public.executions (resume_at)
  where status = 'waiting' and wait_kind = 'delay';

-- Transactional pause: mirrors pause_execution_for_approval's guards (lease,
-- current node, organization scope) without an approval record. The engine
-- calls it instead of running the delay in-process.
create or replace function public.pause_execution_for_wait(
  p_execution_id text,
  p_node_execution_id text,
  p_node_id text,
  p_node_type text,
  p_node_input jsonb,
  p_org_id text,
  p_worker_id uuid,
  p_resume_at timestamptz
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
  if p_resume_at is null or p_resume_at <= now() then
    return jsonb_build_object('error', 'invalid_resume_at');
  end if;

  insert into public.node_executions(
    id, execution_id, node_id, node_type, status, input, output,
    started_at, retry_count, max_retries, worker_lease_id
  ) values (
    p_node_execution_id, p_execution_id, p_node_id, coalesce(p_node_type, 'delay'), 'waiting',
    coalesce(p_node_input, '{}'::jsonb), '{}'::jsonb, now(), 0, 0, p_worker_id
  );

  update public.executions
  set status = 'waiting', resume_token = gen_random_uuid()::text,
      wait_kind = 'delay', resume_at = p_resume_at,
      worker_lease_id = null, worker_heartbeat_at = null,
      updated_at = now()
  where id = p_execution_id;

  return jsonb_build_object(
    'wait', jsonb_build_object(
      'execution_id', p_execution_id, 'node_id', p_node_id,
      'resume_at', p_resume_at, 'wait_kind', 'delay'
    )
  );
end;
$$;

-- Worker sweep: flip due durable delay waits back to 'pending' in one
-- transactional, skip-locked batch. Completing the wait node's checkpoint row
-- with its recorded output is what makes the resumed run skip the sleep —
-- checkpoint replay re-merges the output and walks on.
create or replace function public.resume_due_delay_waits(p_limit integer default 25)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_batch public.executions%rowtype;
  v_row public.node_executions%rowtype;
  v_output jsonb;
  v_protected jsonb;
  v_next_context jsonb;
  v_resumed jsonb := '[]'::jsonb;
  v_now timestamptz := now();
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 100));
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;

  for v_batch in
    select * from public.executions
    where status = 'waiting' and wait_kind = 'delay' and resume_at is not null and resume_at <= v_now
    order by resume_at asc
    limit v_limit
    for update skip locked
  loop
    select * into v_row
    from public.node_executions
    where execution_id = v_batch.id and node_id = v_batch.current_node_id and status = 'waiting'
    order by created_at desc
    limit 1
    for update;
    if not found then
      -- Invariant breach (a waiting delay without its checkpoint row): fail
      -- the execution loudly instead of looping forever on it.
      update public.executions
      set status = 'failed',
          error = jsonb_build_object('message', 'A durable delay lost its wait checkpoint', 'code', 'WAIT_CHECKPOINT_MISSING', 'retryable', false),
          finished_at = v_now,
          wait_kind = null, resume_at = null, resume_token = null,
          worker_lease_id = null, worker_heartbeat_at = null, updated_at = v_now
      where id = v_batch.id;
      continue;
    end if;

    v_output := jsonb_build_object('delayedAt', to_char(v_batch.resume_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));

    -- Mirror of mergeWorkflowNodeOutput: node output keyed by node id and at
    -- the root, with the execution's protected keys (triggerData, private
    -- __laylaflow_*) re-pinned from the original context afterwards.
    select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into v_protected
    from jsonb_each(coalesce(v_batch.context, '{}'::jsonb))
    where key = 'triggerData' or key like '\_\_laylaflow\_%';
    v_next_context := (coalesce(v_batch.context, '{}'::jsonb) - 'triggerData')
      || jsonb_build_object(v_row.node_id, v_output)
      || v_output
      || v_protected;
    if pg_column_size(v_next_context) > 4194304 then
      update public.executions
      set status = 'failed',
          error = jsonb_build_object('message', 'Execution context exceeds the 4 MiB safety limit', 'code', 'CONTEXT_TOO_LARGE', 'retryable', false),
          finished_at = v_now,
          wait_kind = null, resume_at = null, resume_token = null,
          worker_lease_id = null, worker_heartbeat_at = null, updated_at = v_now
      where id = v_batch.id;
      continue;
    end if;

    update public.node_executions
    set status = 'success', output = v_output, error = null,
        finished_at = v_now,
        duration_ms = greatest(0, (extract(epoch from (v_now - coalesce(v_row.started_at, v_now))) * 1000)::bigint)
    where id = v_row.id;

    update public.executions
    set status = 'pending', context = v_next_context,
        wait_kind = null, resume_at = null, resume_token = null,
        current_node_id = null, worker_lease_id = null, worker_heartbeat_at = null,
        error = null, finished_at = null, updated_at = v_now
    where id = v_batch.id;

    v_resumed := v_resumed || jsonb_build_array(jsonb_build_object(
      'id', v_batch.id, 'workflow_id', v_batch.workflow_id, 'project_id', v_batch.project_id,
      'created_by', v_batch.created_by, 'triggered_by', v_batch.triggered_by,
      'trigger_data', v_batch.trigger_data, 'timeout_ms', v_batch.timeout_ms,
      'resume_at', v_batch.resume_at
    ));
  end loop;

  return v_resumed;
end;
$$;

revoke all on function public.pause_execution_for_wait(text,text,text,text,jsonb,text,uuid,timestamptz) from public, anon, authenticated;
grant execute on function public.pause_execution_for_wait(text,text,text,text,jsonb,text,uuid,timestamptz) to service_role;
revoke all on function public.resume_due_delay_waits(integer) from public, anon, authenticated;
grant execute on function public.resume_due_delay_waits(integer) to service_role;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'executions'
      and column_name = 'wait_kind'
  ) then
    raise exception 'FAIL: executions.wait_kind must exist';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'executions'
      and column_name = 'resume_at'
  ) then
    raise exception 'FAIL: executions.resume_at must exist';
  end if;
  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'pause_execution_for_wait'
  ) then
    raise exception 'FAIL: public.pause_execution_for_wait must exist';
  end if;
  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'resume_due_delay_waits'
  ) then
    raise exception 'FAIL: public.resume_due_delay_waits must exist';
  end if;
end $$;
