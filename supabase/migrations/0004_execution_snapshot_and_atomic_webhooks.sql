-- Durable execution correctness: persist the exact workflow definition/version
-- used to create an execution, so later edits cannot change an already queued run.
-- Also provide an atomic webhook delivery counter.

alter table executions
  add column if not exists workflow_version integer not null default 1;

alter table executions
  add column if not exists workflow_definition jsonb;

create index if not exists idx_executions_workflow_version
  on executions(workflow_id, workflow_version);

create or replace function public.increment_webhook_trigger(p_webhook_id text)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  next_count bigint;
begin
  update webhooks
  set trigger_count = trigger_count + 1,
      last_triggered_at = now(),
      updated_at = now()
  where id = p_webhook_id
  returning trigger_count into next_count;

  if not found then
    raise exception 'webhook not found';
  end if;

  return next_count;
end;
$$;

revoke all on function public.increment_webhook_trigger(text) from public;
revoke all on function public.increment_webhook_trigger(text) from anon;
revoke all on function public.increment_webhook_trigger(text) from authenticated;
grant execute on function public.increment_webhook_trigger(text) to service_role;
