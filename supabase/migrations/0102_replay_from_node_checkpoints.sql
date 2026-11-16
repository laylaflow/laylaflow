-- Replay a failed/timeout execution from a chosen step as a NEW execution.
--
-- Semantics differ from resume_execution_from_checkpoints (0088): that RPC
-- carries EVERY successful/skipped step (resume from the first failed step).
-- This RPC carries only the steps upstream of a caller-chosen node, so the
-- new run re-executes the chosen node and everything after it while keeping
-- the recorded results of everything that feeds it.
--
-- The caller (execution engine service) computes the upstream node set from
-- the workflow definition and passes it as p_include_node_ids. The RPC treats
-- the list as the authority: only nodes in that list can have their
-- checkpoints copied, and only their newest successful or skipped record.
--
-- The copy and the insert happen in one transaction, mirroring 0088, so a
-- recovery scan can never observe the new run without its checkpoints.
-- Idempotent per (source, retry key): the same key returns the run created
-- first. Fails closed when the source run is not failed/timeout — a running
-- or pending run cannot be replayed from a step because its checkpoints are
-- still mutating.

create or replace function public.resume_execution_from_node_checkpoints(
  p_source_id text,
  p_new_id text,
  p_workflow_definition jsonb,
  p_workflow_version integer,
  p_created_by uuid,
  p_retry_request_key text,
  p_include_node_ids text[]
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  source_row public.executions%rowtype;
  existing_id text;
  included_count integer;
begin
  if p_retry_request_key is null or length(p_retry_request_key) not between 1 and 200 then
    raise exception 'RESUME_KEY_INVALID';
  end if;

  -- The upstream set must be non-empty and bounded. An empty list would
  -- create a run that re-executes from the trigger with no carried context,
  -- which plain replay already does; a wildly oversized list cannot be a
  -- legitimate upstream set for a workflow that passed DAG validation.
  if p_include_node_ids is null or array_length(p_include_node_ids, 1) is null
     or array_length(p_include_node_ids, 1) < 1
     or array_length(p_include_node_ids, 1) > 2000 then
    raise exception 'RESUME_NODE_LIST_INVALID';
  end if;
  select count(*) into included_count
  from unnest(p_include_node_ids) as n
  where n is null or length(n) < 1 or length(n) > 200;
  if included_count > 0 then
    raise exception 'RESUME_NODE_LIST_INVALID';
  end if;

  select * into source_row from public.executions where id = p_source_id for update;
  if not found then raise exception 'RESUME_SOURCE_NOT_FOUND'; end if;
  if source_row.status not in ('failed', 'timeout') then
    raise exception 'RESUME_SOURCE_NOT_FAILED';
  end if;

  select id into existing_id from public.executions
  where replay_of = p_source_id and retry_request_key = p_retry_request_key;
  if existing_id is not null then return existing_id; end if;

  insert into public.executions(
    id, workflow_id, project_id, workflow_version, workflow_definition, timeout_ms,
    replay_of, retry_request_key, triggered_by, trigger_data, status, context, created_by
  ) values (
    p_new_id, source_row.workflow_id, source_row.project_id, p_workflow_version, p_workflow_definition, source_row.timeout_ms,
    p_source_id, p_retry_request_key, 'retry', source_row.trigger_data, 'pending', source_row.context, p_created_by
  );

  -- One checkpoint per carried step: the newest successful or skipped record,
  -- restricted to the caller-computed upstream set.
  insert into public.node_executions(
    id, execution_id, node_id, node_type, integration_id, status, input, output, error,
    started_at, finished_at, duration_ms, retry_count, max_retries
  )
  select 'nodeexec-' || gen_random_uuid()::text, p_new_id, s.node_id, s.node_type, s.integration_id, s.status, s.input, s.output, s.error,
         s.started_at, s.finished_at, s.duration_ms, s.retry_count, s.max_retries
  from (
    select distinct on (node_id) *
    from public.node_executions
    where execution_id = p_source_id
      and status in ('success', 'skipped')
      and node_id = any(p_include_node_ids)
    order by node_id, created_at desc
  ) s;

  return p_new_id;
end;
$$;

revoke all on function public.resume_execution_from_node_checkpoints(text, text, jsonb, integer, uuid, text, text[]) from public, anon, authenticated;
grant execute on function public.resume_execution_from_node_checkpoints(text, text, jsonb, integer, uuid, text, text[]) to service_role;
