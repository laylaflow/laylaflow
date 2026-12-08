-- 0244_org_automation_pause.sql
-- Organization-wide emergency stop. Owners and admins can pause all automation for their organization:
-- claim_execution then refuses every claim (fresh or stale-lease recovery) for that organization, so no worker
-- starts or resumes a run until it is resumed. Pending runs stay pending; the API can also cancel active runs.
-- Rollback: alter table organizations drop column automation_paused_at, drop column automation_paused_by,
-- drop column automation_pause_reason; then re-apply the claim_execution body from 0207.

alter table public.organizations
  add column if not exists automation_paused_at timestamptz,
  add column if not exists automation_paused_by text,
  add column if not exists automation_pause_reason text;

create or replace function public.claim_execution(
  p_execution_id text,
  p_worker_id uuid,
  p_stale_after_seconds integer default 90,
  p_max_org_running integer default null
)
returns executions
language plpgsql
security definer
set search_path = public
as $$
declare
  current_execution executions%rowtype;
  saved executions%rowtype;
  stale_before timestamptz := now() - make_interval(secs => greatest(p_stale_after_seconds, 10));
  v_org_id text;
  v_org_running integer;
  v_workflow_max integer;
  v_workflow_running integer;
  v_paused_at timestamptz;
begin
  select * into current_execution
  from executions
  where id = p_execution_id
  for update;

  if not found then return null; end if;
  if current_execution.status in ('completed','failed','cancelled','timeout') then return null; end if;

  if current_execution.status = 'running'
     and current_execution.worker_heartbeat_at is not null
     and current_execution.worker_heartbeat_at >= stale_before then
    return null;
  end if;

  -- Emergency stop: an organization with automation_paused_at set starts and resumes nothing. The run
  -- stays as it is (a pending run stays pending) and is picked up again after the owner resumes.
  select o.automation_paused_at into v_paused_at
  from projects p
  join organizations o on o.id = p.org_id
  where p.id = current_execution.project_id;
  if v_paused_at is not null then return null; end if;

  if p_max_org_running is not null and p_max_org_running > 0
     and current_execution.status = 'pending' then
    select p.org_id into v_org_id
    from projects p
    where p.id = current_execution.project_id;
    if v_org_id is not null then
      perform pg_advisory_xact_lock(hashtextextended(v_org_id, 776431));
      select count(*) into v_org_running
      from executions e
      join projects p on p.id = e.project_id
      where p.org_id = v_org_id
        and e.status = 'running';
      if v_org_running >= p_max_org_running then
        return null;
      end if;
    end if;
  end if;

  -- Per-workflow limit (workflows.settings.concurrency.max). Only fresh claims are limited.
  if current_execution.status = 'pending' and current_execution.workflow_id is not null then
    select case
             when jsonb_typeof(w.settings #> '{concurrency,max}') = 'number'
               then least(greatest((w.settings #>> '{concurrency,max}')::numeric, 1), 50)::integer
             else null
           end
      into v_workflow_max
    from workflows w
    where w.id = current_execution.workflow_id;
    if v_workflow_max is not null then
      perform pg_advisory_xact_lock(hashtextextended(current_execution.workflow_id, 776432));
      select count(*) into v_workflow_running
      from executions e
      where e.workflow_id = current_execution.workflow_id
        and e.status = 'running'
        and e.id <> p_execution_id;
      if v_workflow_running >= v_workflow_max then
        return null;
      end if;
    end if;
  end if;

  update executions
  set status = 'running',
      started_at = coalesce(started_at, now()),
      worker_lease_id = p_worker_id,
      worker_heartbeat_at = now(),
      updated_at = now()
  where id = p_execution_id
  returning * into saved;

  return saved;
end;
$$;

revoke all on function public.claim_execution(text, uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.claim_execution(text, uuid, integer, integer) to service_role;
