-- Resume a failed execution from its checkpoints as a NEW execution.
-- The new run starts with the old run's context and a copy of every successful
-- and skipped step record, so the engine's existing checkpoint resume never runs
-- those steps again (no repeated emails, payments or HTTP writes). The copy and the
-- insert happen in one transaction: a recovery scan can never see the new run
-- without its checkpoints. The old run is only read, never changed.
-- Idempotent per (source, retry key): the same key returns the run created first.
create or replace function public.resume_execution_from_checkpoints(
  p_source_id text,
  p_new_id text,
  p_workflow_definition jsonb,
  p_workflow_version integer,
  p_created_by uuid,
  p_retry_request_key text
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  source_row public.executions%rowtype;
  existing_id text;
begin
  if p_retry_request_key is null or length(p_retry_request_key) not between 1 and 200 then
    raise exception 'RESUME_KEY_INVALID';
  end if;

  select * into source_row from public.executions where id = p_source_id for update;
  if not found then raise exception 'RESUME_SOURCE_NOT_FOUND'; end if;
  if source_row.status <> 'failed' then raise exception 'RESUME_SOURCE_NOT_FAILED'; end if;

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

  -- One checkpoint per step: the newest successful or skipped record.
  insert into public.node_executions(
    id, execution_id, node_id, node_type, integration_id, status, input, output, error,
    started_at, finished_at, duration_ms, retry_count, max_retries
  )
  select 'nodeexec-' || gen_random_uuid()::text, p_new_id, s.node_id, s.node_type, s.integration_id, s.status, s.input, s.output, s.error,
         s.started_at, s.finished_at, s.duration_ms, s.retry_count, s.max_retries
  from (
    select distinct on (node_id) *
    from public.node_executions
    where execution_id = p_source_id and status in ('success', 'skipped')
    order by node_id, created_at desc
  ) s;

  return p_new_id;
end;
$$;

revoke all on function public.resume_execution_from_checkpoints(text, text, jsonb, integer, uuid, text) from public, anon, authenticated;
grant execute on function public.resume_execution_from_checkpoints(text, text, jsonb, integer, uuid, text) to service_role;
