-- Reconcile webhook delivery reservations that became attached to an execution
-- but could not complete the final idempotency-state transition due to a
-- transient database failure. This keeps a successfully-created execution
-- deduplicated instead of releasing its key and allowing a duplicate run.
create or replace function public.reconcile_webhook_deliveries(
  p_limit integer default 100
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  row_count_fixed integer := 0;
  row_item record;
begin
  for row_item in
    select wd.webhook_id, wd.idempotency_key, wd.execution_id, wd.updated_at,
           e.id as existing_execution_id
    from public.webhook_deliveries wd
    left join public.executions e on e.id = wd.execution_id
    where wd.status = 'pending'
      and wd.attached_at is not null
    order by wd.updated_at asc
    limit greatest(1, least(coalesce(p_limit, 100), 1000))
    for update of wd skip locked
  loop
    if row_item.existing_execution_id is not null then
      update public.webhook_deliveries
      set status = 'queued', updated_at = now()
      where webhook_id = row_item.webhook_id
        and idempotency_key = row_item.idempotency_key
        and status = 'pending'
        and attached_at is not null;
      row_count_fixed := row_count_fixed + 1;
    end if;
  end loop;

  return row_count_fixed;
end;
$$;

revoke all on function public.reconcile_webhook_deliveries(integer) from public, anon, authenticated;
grant execute on function public.reconcile_webhook_deliveries(integer) to service_role;
