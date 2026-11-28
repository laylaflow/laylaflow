-- Durable post-repair outcome tracking.
-- The first post-apply execution on the exact repaired workflow version to
-- reach a terminal state becomes the verification run. No run is replayed.

alter table public.execution_ai_incidents
  add column if not exists outcome_status text,
  add column if not exists outcome_execution_id text,
  add column if not exists outcome_recorded_at timestamptz;

-- Backfill before adding the consistency constraint so upgrades with existing
-- applied incidents remain valid.
update public.execution_ai_incidents
set outcome_status = 'awaiting_verification'
where status = 'applied' and outcome_status is null;

alter table public.execution_ai_incidents
  drop constraint if exists execution_ai_incidents_outcome_status_check;
alter table public.execution_ai_incidents
  add constraint execution_ai_incidents_outcome_status_check
  check (outcome_status is null or outcome_status in ('awaiting_verification','succeeded','failed','timed_out','cancelled'));

alter table public.execution_ai_incidents
  drop constraint if exists execution_ai_incidents_outcome_consistency_check;
alter table public.execution_ai_incidents
  add constraint execution_ai_incidents_outcome_consistency_check
  check (
    (status <> 'applied' and outcome_status is null and outcome_execution_id is null and outcome_recorded_at is null)
    or (status = 'applied' and outcome_status = 'awaiting_verification' and outcome_execution_id is null and outcome_recorded_at is null)
    or (status = 'applied' and outcome_status in ('succeeded','failed','timed_out','cancelled')
      and outcome_execution_id is not null and outcome_recorded_at is not null)
  );

create index if not exists idx_execution_ai_incidents_outcome_pending
  on public.execution_ai_incidents(workflow_id, applied_version, applied_at)
  where outcome_status = 'awaiting_verification';
create unique index if not exists idx_execution_ai_incidents_outcome_execution
  on public.execution_ai_incidents(outcome_execution_id)
  where outcome_execution_id is not null;

alter table public.execution_ai_incident_events
  drop constraint if exists execution_ai_incident_events_event_type_check;
alter table public.execution_ai_incident_events
  add constraint execution_ai_incident_events_event_type_check
  check (event_type in ('diagnosed','approved','rejected','applied','apply_failed','stale','expired','outcome_recorded'));

create or replace function public.initialize_execution_ai_incident_outcome()
returns trigger language plpgsql set search_path = pg_catalog, public as $fn$
begin
  if new.status = 'applied' and old.status is distinct from 'applied' then
    new.outcome_status := 'awaiting_verification';
    new.outcome_execution_id := null;
    new.outcome_recorded_at := null;
  end if;
  return new;
end; $fn$;

drop trigger if exists execution_ai_incident_outcome_initialize on public.execution_ai_incidents;
create trigger execution_ai_incident_outcome_initialize
before update of status on public.execution_ai_incidents
for each row execute function public.initialize_execution_ai_incident_outcome();

create or replace function public.record_execution_ai_incident_outcome()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $fn$
declare
  incident_row public.execution_ai_incidents%rowtype;
  outcome text;
begin
  if tg_op = 'UPDATE' then
    if old.status is not distinct from new.status then return new; end if;
  end if;

  outcome := case new.status
    when 'completed' then 'succeeded'
    when 'failed' then 'failed'
    when 'timeout' then 'timed_out'
    when 'cancelled' then 'cancelled'
    else null
  end;
  if outcome is null then return new; end if;

  -- A concurrent terminal transition can claim at most one incident because
  -- the row is locked and the outcome_execution_id unique index is the final
  -- database-level guard. Only runs started after apply are eligible.
  select *
    into incident_row
    from public.execution_ai_incidents
   where workflow_id = new.workflow_id
     and applied_version = new.workflow_version
     and outcome_status = 'awaiting_verification'
     and outcome_execution_id is null
     and coalesce(new.started_at, new.created_at) > applied_at
   order by applied_at asc
   limit 1
   for update;

  if not found then return new; end if;

  update public.execution_ai_incidents
     set outcome_status = outcome,
         outcome_execution_id = new.id,
         outcome_recorded_at = now(),
         updated_at = now()
   where id = incident_row.id;

  insert into public.execution_ai_incident_events(org_id, incident_id, actor_id, event_type, metadata)
  values (
    incident_row.org_id,
    incident_row.id,
    new.created_by,
    'outcome_recorded',
    jsonb_build_object(
      'outcome', outcome,
      'execution_status', new.status,
      'execution_id', new.id,
      'workflow_version', new.workflow_version
    )
  );

  return new;
end; $fn$;

revoke all on function public.initialize_execution_ai_incident_outcome() from public, anon, authenticated;
revoke all on function public.record_execution_ai_incident_outcome() from public, anon, authenticated;

drop trigger if exists execution_ai_incident_outcome_record on public.executions;
drop trigger if exists execution_ai_incident_outcome_record_insert on public.executions;
drop trigger if exists execution_ai_incident_outcome_record_update on public.executions;
create trigger execution_ai_incident_outcome_record_insert
after insert on public.executions
for each row execute function public.record_execution_ai_incident_outcome();
create trigger execution_ai_incident_outcome_record_update
after update of status on public.executions
for each row execute function public.record_execution_ai_incident_outcome();

comment on column public.execution_ai_incidents.outcome_status is
  'Outcome of the first post-apply execution to reach a terminal state on the exact workflow version produced by this repair.';
comment on column public.execution_ai_incidents.outcome_execution_id is
  'Execution used to verify the applied repair; retained as an identifier for audit even if execution data is later pruned.';
