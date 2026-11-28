-- Advanced workflow controls + scheduler support.

alter table node_executions drop constraint if exists node_executions_status_check;
alter table node_executions add constraint node_executions_status_check check (status in ('pending','running','waiting','success','error','skipped','timeout'));

alter table executions add column if not exists resume_token text;
create unique index if not exists idx_executions_resume_token on executions(resume_token) where resume_token is not null;

-- Secure scheduler claim: one worker can claim one due schedule at a time.
create or replace function public.claim_due_schedules(p_limit integer default 50)
returns table(id text, workflow_id text, org_id text, cron text, timezone text)
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() <> 'service_role' then raise exception 'service_role required'; end if;
  return query
  update public.workflow_schedules s
  set next_run_at = null,
      last_run_at = now(),
      updated_at = now()
  where s.id in (
    select s2.id
    from public.workflow_schedules s2
    where s2.enabled = true
      and (s2.next_run_at is null or s2.next_run_at <= now())
    order by coalesce(s2.next_run_at, to_timestamp(0)), s2.created_at
    for update skip locked
    limit greatest(1, least(coalesce(p_limit,50),200))
  )
  returning s.id, s.workflow_id, s.org_id, s.cron, s.timezone;
end;
$$;
revoke all on function public.claim_due_schedules(integer) from public, anon, authenticated;
grant execute on function public.claim_due_schedules(integer) to service_role;
