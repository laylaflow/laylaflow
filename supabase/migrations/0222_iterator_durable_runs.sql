-- Durable "Run once per item": lists above the in-memory threshold run through
-- a checkpointed iterator run, so a loop can process thousands of records
-- across many execution attempts without repeating a side effect.
--
-- The in-memory loop keeps every item output in the execution context and runs
-- inside one attempt, which caps it at 200 items. The durable loop spills its
-- progress into workflow_iterator_runs + workflow_iterator_items (one row per
-- settled item, sealed at rest like node outputs), pauses the execution
-- transactionally before its slice of the attempt's time budget runs out, and
-- resumes from its cursor when the sweep flips the wait back to 'pending'.
--
-- Unlike the durable delay (0112), the sweep must NOT complete the step's
-- checkpoint row: the resumed run re-enters the step, the engine's durable
-- iterator continues from the recorded cursor, and only the final slice writes
-- the step's summary output. The step's node_executions row of each paused
-- slice stays 'waiting' — history of where the loop paused — while the new
-- attempt inserts a fresh row like any other execution.
--
-- Worker crash while an item is mid-flight keeps the existing safety rule
-- (0046): the node row is 'running', so reconcile marks the outcome ambiguous
-- and the execution fails; the recorded run stays 'running' (failed/timeout
-- executions keep their runs resumable), so "Resume from failed step"
-- continues from the cursor and never repeats a settled item.

create table if not exists public.workflow_iterator_runs (
  id uuid primary key default gen_random_uuid(),
  execution_id text not null,
  node_id text not null,
  workflow_id text not null,
  project_id text not null,
  org_id text not null,
  items_total integer not null check (items_total >= 0),
  batch_size integer not null default 25 check (batch_size between 1 and 100),
  completed_through integer not null default -1 check (completed_through >= -1),
  source_hash text not null,
  stopped_at integer,
  status text not null default 'running' check (status in ('running', 'completed', 'failed', 'aborted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists workflow_iterator_runs_execution_idx
  on public.workflow_iterator_runs (execution_id, node_id, created_at desc);
create index if not exists workflow_iterator_runs_running_idx
  on public.workflow_iterator_runs (status)
  where status = 'running';

-- One live loop per execution step: a replayed attempt must never fork a
-- second concurrent run over the same list.
create unique index if not exists workflow_iterator_runs_one_running_idx
  on public.workflow_iterator_runs (execution_id, node_id)
  where status = 'running';

create table if not exists public.workflow_iterator_items (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.workflow_iterator_runs (id) on delete cascade,
  item_index integer not null check (item_index >= 0),
  status text not null check (status in ('completed', 'skipped', 'failed')),
  output jsonb,
  error jsonb,
  duration_ms integer,
  created_at timestamptz not null default now()
);

create unique index if not exists workflow_iterator_items_one_row_idx
  on public.workflow_iterator_items (run_id, item_index);
create index if not exists workflow_iterator_items_run_status_idx
  on public.workflow_iterator_items (run_id, status, item_index);

alter table public.workflow_iterator_runs enable row level security;
alter table public.workflow_iterator_items enable row level security;

-- Members read the loop's progress through their organization's projects, the
-- same boundary node_executions enforces. Writes go through the service role
-- (the engine's admin client); the policy's with-check mirrors node_executions
-- so the table is governed exactly like the rest of the run history.
create policy workflow_iterator_runs_member on public.workflow_iterator_runs
  for all using (
    exists (
      select 1 from public.executions e
      join public.projects p on p.id = e.project_id
      where e.id = execution_id and is_org_member(p.org_id)
    )
  )
  with check (
    exists (
      select 1 from public.executions e
      join public.projects p on p.id = e.project_id
      where e.id = execution_id and is_org_member(p.org_id)
    )
  );

create policy workflow_iterator_items_member on public.workflow_iterator_items
  for all using (
    exists (
      select 1 from public.workflow_iterator_runs r
      join public.executions e on e.id = r.execution_id
      join public.projects p on p.id = e.project_id
      where r.id = run_id and is_org_member(p.org_id)
    )
  )
  with check (
    exists (
      select 1 from public.workflow_iterator_runs r
      join public.executions e on e.id = r.execution_id
      join public.projects p on p.id = e.project_id
      where r.id = run_id and is_org_member(p.org_id)
    )
  );

-- Transactional pause for a loop's next slice: mirrors pause_execution_for_wait's
-- guards (lease, current node, organization scope), but the step's node row
-- already exists (the engine began the attempt before the loop ran), so it is
-- moved to 'waiting' instead of inserted. The execution parks with wait_kind
-- 'iterator' and its lease released; the sweep re-queues it without completing
-- any checkpoint.
create or replace function public.pause_execution_for_iterator_wait(
  p_execution_id text,
  p_node_execution_id text,
  p_node_id text,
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

  update public.node_executions
  set status = 'waiting'
  where id = p_node_execution_id
    and execution_id = p_execution_id
    and node_id = p_node_id
    and status = 'running';
  if not found then
    return jsonb_build_object('error', 'node_execution_not_running');
  end if;

  update public.executions
  set status = 'waiting', resume_token = gen_random_uuid()::text,
      wait_kind = 'iterator', resume_at = p_resume_at,
      worker_lease_id = null, worker_heartbeat_at = null,
      updated_at = now()
  where id = p_execution_id;

  return jsonb_build_object(
    'wait', jsonb_build_object(
      'execution_id', p_execution_id, 'node_id', p_node_id,
      'resume_at', p_resume_at, 'wait_kind', 'iterator'
    )
  );
end;
$$;

-- Worker sweep for paused loops: flip due iterator waits back to 'pending' so
-- the standard queue pipeline re-runs the execution and the engine continues
-- the loop from its recorded cursor. Unlike resume_due_delay_waits this
-- touches no node row and merges nothing into the context: the loop is not
-- done, its checkpoint must not count as completed. Housekeeping in the same
-- transactional pass: loops whose execution ended cancelled or completed can
-- never resume, so their runs are marked aborted; runs whose execution row was
-- removed by retention are deleted (items cascade).
create or replace function public.resume_due_iterator_waits(p_limit integer default 25)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_batch public.executions%rowtype;
  v_resumed jsonb := '[]'::jsonb;
  v_now timestamptz := now();
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 100));
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;

  -- Housekeeping first, so the resumed batch reflects a clean estate.
  update public.workflow_iterator_runs r
  set status = 'aborted', updated_at = v_now
  from public.executions e
  where r.execution_id = e.id
    and r.status = 'running'
    and e.status in ('completed', 'cancelled');

  delete from public.workflow_iterator_runs r
  where not exists (select 1 from public.executions e where e.id = r.execution_id);

  for v_batch in
    select * from public.executions
    where status = 'waiting' and wait_kind = 'iterator' and resume_at is not null and resume_at <= v_now
    order by resume_at asc
    limit v_limit
    for update skip locked
  loop
    update public.executions
    set status = 'pending',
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

create index if not exists executions_due_iterator_waits_idx
  on public.executions (resume_at)
  where status = 'waiting' and wait_kind = 'iterator';

comment on column public.executions.wait_kind is
  'What a waiting execution waits for: ''delay'' for a durable delay step, ''iterator'' for a durable run-once-per-item slice; null for human approvals and non-waiting rows.';

revoke all on function public.pause_execution_for_iterator_wait(text,text,text,text,uuid,timestamptz) from public, anon, authenticated;
grant execute on function public.pause_execution_for_iterator_wait(text,text,text,text,uuid,timestamptz) to service_role;
revoke all on function public.resume_due_iterator_waits(integer) from public, anon, authenticated;
grant execute on function public.resume_due_iterator_waits(integer) to service_role;

do $$
begin
  if not exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'workflow_iterator_runs'
  ) then
    raise exception 'FAIL: public.workflow_iterator_runs must exist';
  end if;
  if not exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'workflow_iterator_items'
  ) then
    raise exception 'FAIL: public.workflow_iterator_items must exist';
  end if;
  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public' and indexname = 'workflow_iterator_runs_one_running_idx'
  ) then
    raise exception 'FAIL: unique running-run index must exist';
  end if;
  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'pause_execution_for_iterator_wait'
  ) then
    raise exception 'FAIL: public.pause_execution_for_iterator_wait must exist';
  end if;
  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'resume_due_iterator_waits'
  ) then
    raise exception 'FAIL: public.resume_due_iterator_waits must exist';
  end if;
end $$;
