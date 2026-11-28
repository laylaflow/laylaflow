-- Aggregate invoice totals can exceed PostgreSQL bigint even though each imported
-- line is bounded. Use exact numeric aggregates and text outputs so a large legitimate total never
-- overflows or gets rounded when it crosses the PostgREST JSON boundary.
drop function if exists public.get_ai_invoice_reconciliation(text);

create function public.get_ai_invoice_reconciliation(p_org_id text)
returns table(
  provider text, period_start timestamptz, period_end timestamptz,
  invoice_count bigint, line_count bigint, actual_cost_microusd text,
  estimated_cost_microusd text, variance_microusd text, unpriced_runs bigint
)
language sql stable security definer set search_path = public
as $$
  with actual as (
    select l.provider, l.period_start, l.period_end,
      count(distinct l.invoice_id) as invoice_count, count(*) as line_count,
      sum(l.amount_microusd::numeric) as actual_cost_microusd
    from public.ai_provider_invoice_lines l
    where l.org_id = p_org_id
    group by l.provider, l.period_start, l.period_end
  ), estimates as (
    select a.provider, a.period_start, a.period_end,
      coalesce(sum(r.estimated_cost_microusd::numeric) filter (where r.cost_status = 'priced' and r.status = 'completed'), 0::numeric) as estimated_cost_microusd,
      count(r.run_id) filter (where r.run_id is not null and coalesce(r.cost_status, 'usage_incomplete') <> 'priced')::bigint as unpriced_runs
    from actual a
    left join public.ai_budget_reservations r
      on r.org_id = p_org_id and lower(r.provider) = lower(a.provider)
      and r.created_at >= a.period_start and r.created_at < a.period_end
    group by a.provider, a.period_start, a.period_end
  )
  select a.provider, a.period_start, a.period_end, a.invoice_count, a.line_count,
    a.actual_cost_microusd::text, e.estimated_cost_microusd::text,
    (a.actual_cost_microusd - e.estimated_cost_microusd)::text as variance_microusd,
    e.unpriced_runs
  from actual a join estimates e using (provider, period_start, period_end)
  order by a.period_start desc, a.provider asc
  limit 100;
$$;
revoke all on function public.get_ai_invoice_reconciliation(text) from public, anon, authenticated;
grant execute on function public.get_ai_invoice_reconciliation(text) to service_role;
