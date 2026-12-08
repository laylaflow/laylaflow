-- 0139: bind webhook-origin executions to their source endpoint so the
-- delivery workspace can detect executions whose idempotency ledger row is
-- missing. The nullable FK preserves execution history if an endpoint is deleted.
alter table public.executions
  add column if not exists source_webhook_id text
    references public.webhooks(id) on delete set null;

create index if not exists idx_executions_source_webhook_created
  on public.executions(source_webhook_id, created_at desc)
  where source_webhook_id is not null and replay_of is null;

-- Tenant- and endpoint-scoped safe repair. Only attached pending reservations
-- with a durable execution in the same project may advance to queued. Missing
-- executions, unattached reservations, and queued jobs are deliberately untouched.
create or replace function public.reconcile_webhook_delivery_for_endpoint(
  p_webhook_id text,
  p_project_id text,
  p_limit integer default 100
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  fixed_count integer := 0;
begin
  if not exists (
    select 1 from public.webhooks
    where id = p_webhook_id and project_id = p_project_id
  ) then
    raise exception 'webhook endpoint not found in project';
  end if;

  with candidates as (
    select wd.webhook_id, wd.idempotency_key
    from public.webhook_deliveries wd
    join public.executions e
      on e.id = wd.execution_id
     and e.project_id = p_project_id
    where wd.webhook_id = p_webhook_id
      and wd.status = 'pending'
      and wd.attached_at is not null
      and wd.execution_id is not null
    order by wd.updated_at asc
    limit greatest(1, least(coalesce(p_limit, 100), 500))
    for update of wd skip locked
  ),
  repaired as (
    update public.webhook_deliveries wd
       set status = 'queued', updated_at = now()
      from candidates c
     where wd.webhook_id = c.webhook_id
       and wd.idempotency_key = c.idempotency_key
       and wd.status = 'pending'
       and wd.attached_at is not null
    returning 1
  )
  select count(*)::integer into fixed_count from repaired;

  return fixed_count;
end;
$$;

revoke all on function public.reconcile_webhook_delivery_for_endpoint(text,text,integer)
  from public, anon, authenticated;
grant execute on function public.reconcile_webhook_delivery_for_endpoint(text,text,integer)
  to service_role;
