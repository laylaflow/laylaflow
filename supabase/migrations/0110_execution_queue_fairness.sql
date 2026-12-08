-- Phase 2 queue reliability (docs/REMAINING_WORK_ALL_PHASES.md, work package
-- 2.4 "Queue and worker reliability"): per-organization execution concurrency
-- ceilings and bounded republish with poison-job dead-lettering.
--
-- 1. New durable columns on executions:
--    - queue_republish_count: how many times the worker's pending-recovery
--      loop has republished this execution after a failed attempt cycle.
--      Bounded retries with an explicit terminal state (dead-letter) replace
--      the previous unbounded republish loop for structurally stuck rows.
--    - queue_deferred_at: when the worker last declined a claim because the
--      organization was at its concurrency ceiling. Backpressure is waiting,
--      not failure: recently deferred rows are republished without counting.
--    - dead_letter_reason: plaintext reason code recorded when an execution
--      is terminally dead-lettered. Codes only — never payloads or secrets.
--
-- 2. claim_execution gains an optional p_max_org_running ceiling. When the
--    parameter is provided and the row is a fresh claim (status 'pending'),
--    the RPC counts the organization's running executions under a per-org
--    advisory lock and declines (returns null) at the ceiling, leaving the
--    row pending so the recovery cycle republishes it oldest-first (FIFO
--    fairness). Stale-lease recovery is never ceiling-blocked. Omitting the
--    parameter preserves the previous behavior exactly, so existing callers
--    (three-argument form) keep working through the new defaults.

alter table executions add column if not exists queue_republish_count integer not null default 0;
alter table executions add column if not exists queue_deferred_at timestamptz;
alter table executions add column if not exists dead_letter_reason text;

create index if not exists idx_executions_dead_letter
  on executions(project_id, finished_at)
  where dead_letter_reason is not null;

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

  -- Per-organization concurrency ceiling (work package 2.4). Applies only to
  -- fresh claims of pending rows; reclaiming a stale running lease must
  -- always proceed regardless of the ceiling so crash recovery is never
  -- blocked by backpressure. The advisory lock serializes fresh claims per
  -- organization, making the running count and the status transition atomic
  -- within the claim transaction (no overshoot between concurrent workers).
  -- A declined claim returns null: the row stays pending and the worker's
  -- recovery loop republishes it on a later cycle.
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

-- The pre-0110 three-argument identity is superseded: the new four-argument
-- function covers three-argument calls through its parameter defaults.
drop function if exists public.claim_execution(text, uuid, integer);

revoke all on function public.claim_execution(text, uuid, integer, integer) from public;
revoke all on function public.claim_execution(text, uuid, integer, integer) from anon;
revoke all on function public.claim_execution(text, uuid, integer, integer) from authenticated;
grant execute on function public.claim_execution(text, uuid, integer, integer) to service_role;
