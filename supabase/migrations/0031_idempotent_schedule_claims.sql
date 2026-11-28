-- Fence scheduler claims and make each cron occurrence idempotent across crashes.
alter table public.workflow_schedules
  add column if not exists schedule_claimed_at timestamptz,
  add column if not exists schedule_claimed_for timestamptz,
  add column if not exists schedule_claim_token uuid;

alter table public.executions add column if not exists schedule_run_key text;
create unique index if not exists idx_executions_schedule_run_key
  on public.executions(schedule_run_key) where schedule_run_key is not null;

create index if not exists idx_workflow_schedules_claim_recovery
  on public.workflow_schedules(enabled, next_run_at, schedule_claimed_at);

drop function if exists public.claim_due_schedules(integer);
create function public.claim_due_schedules(p_limit integer default 50)
returns table(id text, workflow_id text, org_id text, cron text, timezone text, scheduled_for timestamptz, claim_token uuid)
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() <> 'service_role' then raise exception 'service_role required'; end if;
  return query
  with candidates as (
    select s.id
    from public.workflow_schedules s
    where s.enabled = true
      and (s.next_run_at is null or s.next_run_at <= now())
      and (s.schedule_claimed_at is null or s.schedule_claimed_at < now() - interval '5 minutes')
    order by coalesce(s.next_run_at, to_timestamp(0)), s.created_at
    for update skip locked
    limit greatest(1, least(coalesce(p_limit, 50), 200))
  )
  update public.workflow_schedules s
  set schedule_claimed_for = coalesce(s.schedule_claimed_for, s.next_run_at, now()),
      schedule_claimed_at = now(),
      schedule_claim_token = gen_random_uuid(),
      updated_at = now()
  from candidates c
  where s.id = c.id
  returning s.id, s.workflow_id, s.org_id, s.cron, s.timezone,
    s.schedule_claimed_for, s.schedule_claim_token;
end;
$$;

revoke all on function public.claim_due_schedules(integer) from public, anon, authenticated;
grant execute on function public.claim_due_schedules(integer) to service_role;
