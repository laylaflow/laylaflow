-- Schedule policies (Phase 2 scheduling semantics): explicit missed-run and
-- overlap behavior per schedule, replacing implicit defaults with configurable,
-- tested policy values. Defaults preserve the pre-existing behavior exactly:
-- 'run_latest' = a missed occurrence still gets its single catch-up run;
-- 'allow' = scheduled occurrences may overlap a still-running execution.
alter table public.workflow_schedules
  add column if not exists missed_run_policy text not null default 'run_latest'
    check (missed_run_policy in ('run_latest', 'skip_next')),
  add column if not exists overlap_policy text not null default 'allow'
    check (overlap_policy in ('allow', 'skip_if_running'));

-- The claim RPC must hand the claimed schedule's policies to the worker so the
-- skip decisions happen under the same claim/claim-token fencing as the run.
drop function if exists public.claim_due_schedules(integer);
create function public.claim_due_schedules(p_limit integer default 50)
returns table(id text, workflow_id text, org_id text, cron text, timezone text, scheduled_for timestamptz, claim_token uuid, missed_run_policy text, overlap_policy text)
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
    s.schedule_claimed_for, s.schedule_claim_token,
    s.missed_run_policy, s.overlap_policy;
end;
$$;

revoke all on function public.claim_due_schedules(integer) from public, anon, authenticated;
grant execute on function public.claim_due_schedules(integer) to service_role;
