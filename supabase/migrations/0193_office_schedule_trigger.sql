-- 0193_office_schedule_trigger.sql
-- Virtual Office: a Schedule trigger node. A graph can now start on a cron
-- timer as well as on a webhook or a manual test run.
--
--   1. office_workflow_nodes.type accepts 'trigger_schedule'.
--   2. office_schedule_state: one row per schedule node holding the cron
--      expression it was last planned for, the next due time and a claim, so
--      several workers never fire the same occurrence twice.
--   3. claim_due_office_schedules(): service-role only, FOR UPDATE SKIP LOCKED.

alter table public.office_workflow_nodes
  drop constraint if exists office_workflow_nodes_type_check;
alter table public.office_workflow_nodes
  add constraint office_workflow_nodes_type_check
  check (type in ('trigger_webhook', 'trigger_schedule', 'agent', 'http', 'action'));

create table if not exists public.office_schedule_state (
  node_id text primary key references public.office_workflow_nodes(id) on delete cascade,
  org_id text not null references public.organizations(id) on delete cascade,
  cron text not null check (length(cron) <= 120),
  timezone text not null default 'UTC' check (length(timezone) <= 80),
  next_run_at timestamptz,
  last_run_at timestamptz,
  claimed_at timestamptz,
  claim_token uuid,
  updated_at timestamptz not null default now()
);

create index if not exists office_schedule_state_due_idx
  on public.office_schedule_state (next_run_at)
  where next_run_at is not null;

alter table public.office_schedule_state enable row level security;
revoke all on public.office_schedule_state from anon, authenticated;

create or replace function public.claim_due_office_schedules(p_limit integer default 25)
returns table(node_id text, org_id text, cron text, timezone text, scheduled_for timestamptz, claim_token uuid)
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() <> 'service_role' then raise exception 'service_role required'; end if;
  return query
  with candidates as (
    select s.node_id
    from public.office_schedule_state s
    where s.next_run_at is not null
      and s.next_run_at <= now()
      and (s.claimed_at is null or s.claimed_at < now() - interval '5 minutes')
    order by s.next_run_at
    for update skip locked
    limit greatest(1, least(coalesce(p_limit, 25), 100))
  )
  update public.office_schedule_state s
  set claimed_at = now(),
      claim_token = gen_random_uuid(),
      updated_at = now()
  from candidates c
  where s.node_id = c.node_id
  returning s.node_id, s.org_id, s.cron, s.timezone, s.next_run_at, s.claim_token;
end;
$$;

revoke all on function public.claim_due_office_schedules(integer) from public, anon, authenticated;
grant execute on function public.claim_due_office_schedules(integer) to service_role;
