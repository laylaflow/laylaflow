-- Read-only counts of durable WhatsApp / native error-trigger deliveries for the Prometheus scrape.
-- Rollback: drop function public.workflow_trigger_delivery_metrics();
create or replace function public.workflow_trigger_delivery_metrics()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'pending', count(*) filter (where status = 'pending'),
    'delivering', count(*) filter (where status = 'delivering'),
    'retrying', count(*) filter (where status = 'retrying'),
    'dead', count(*) filter (where status = 'dead'),
    'delivered_1h', count(*) filter (where status = 'delivered' and delivered_at >= now() - interval '1 hour'),
    'oldest_due_seconds', coalesce(max(extract(epoch from (now() - next_attempt_at))) filter (where status in ('pending', 'retrying') and next_attempt_at <= now()), 0)::bigint,
    'events_undiscovered', (select count(*) from public.workflow_trigger_events where discovery_status <> 'discovered')
  )
  from public.workflow_trigger_deliveries;
$$;

revoke all on function public.workflow_trigger_delivery_metrics() from public, anon, authenticated;
grant execute on function public.workflow_trigger_delivery_metrics() to service_role;
