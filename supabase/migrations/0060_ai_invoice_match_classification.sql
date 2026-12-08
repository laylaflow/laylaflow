-- Split request-level invoice lines into exact matches, missing request matches,
-- and ambiguous matches. Aggregate provider cost lines remain unallocated.
create or replace function public.get_ai_invoice_request_reconciliation_v2(p_org_id text)
returns table(
 provider text,period_start timestamptz,period_end timestamptz,invoice_count bigint,line_count bigint,
 actual_cost_microusd text,estimated_cost_microusd text,variance_microusd text,unpriced_runs bigint,
 matched_actual_microusd text,unallocated_actual_microusd text,matched_request_lines bigint,unallocated_request_lines bigint,
 matched_estimated_microusd text,unmatched_estimated_microusd text,
 unmatched_actual_microusd text,ambiguous_actual_microusd text,unmatched_request_lines bigint,ambiguous_request_lines bigint
)
language sql stable security definer set search_path=public as $$
with periods as (
 select provider,period_start,period_end,count(distinct invoice_id)::bigint invoice_count,count(*)::bigint line_count,sum(amount_microusd)::numeric actual
 from public.ai_provider_invoice_lines where org_id=p_org_id group by provider,period_start,period_end
), matches as (
 select l.id,l.provider,l.period_start,l.period_end,l.amount_microusd,count(distinct r.run_id)::bigint match_count,
 min(r.run_id::text) filter(where r.run_id is not null) run_id
 from public.ai_provider_invoice_lines l
 left join public.ai_budget_reservations r on r.org_id=l.org_id and lower(r.provider)=lower(l.provider)
 and l.request_id is not null and l.request_id=any(coalesce(r.provider_request_ids,'{}'::text[]))
 and r.created_at>=l.period_start and r.created_at<l.period_end
 where l.org_id=p_org_id group by l.id,l.provider,l.period_start,l.period_end,l.amount_microusd
), line_totals as (
 select provider,period_start,period_end,
 coalesce(sum(amount_microusd) filter(where match_count=1),0)::numeric matched_actual,
 coalesce(sum(amount_microusd) filter(where match_count<>1),0)::numeric unallocated_actual,
 coalesce(sum(amount_microusd) filter(where match_count=0),0)::numeric unmatched_actual,
 coalesce(sum(amount_microusd) filter(where match_count>1),0)::numeric ambiguous_actual,
 count(*) filter(where match_count=1)::bigint matched_lines,
 count(*) filter(where match_count<>1)::bigint unallocated_lines,
 count(*) filter(where match_count=0)::bigint unmatched_lines,
 count(*) filter(where match_count>1)::bigint ambiguous_lines
 from matches group by provider,period_start,period_end
), matched_runs as (
 select distinct provider,period_start,period_end,run_id from matches where match_count=1 and run_id is not null
), estimates as (
 select p.provider,p.period_start,p.period_end,
 coalesce(sum(r.estimated_cost_microusd) filter(where r.cost_status='priced' and r.status='completed'),0)::numeric estimated,
 count(r.run_id) filter(where r.run_id is not null and coalesce(r.cost_status,'usage_incomplete')<>'priced')::bigint unpriced,
 coalesce(sum(r.estimated_cost_microusd) filter(where r.cost_status='priced' and r.status='completed' and mr.run_id is not null),0)::numeric matched_estimated
 from periods p left join public.ai_budget_reservations r on r.org_id=p_org_id and lower(r.provider)=lower(p.provider)
 and r.created_at>=p.period_start and r.created_at<p.period_end
 left join matched_runs mr on mr.provider=p.provider and mr.period_start=p.period_start and mr.period_end=p.period_end and mr.run_id=r.run_id::text
 group by p.provider,p.period_start,p.period_end
)
select p.provider,p.period_start,p.period_end,p.invoice_count,p.line_count,p.actual::text,e.estimated::text,
 (p.actual-e.estimated)::text,e.unpriced,lt.matched_actual::text,lt.unallocated_actual::text,lt.matched_lines,lt.unallocated_lines,
 e.matched_estimated::text,(e.estimated-e.matched_estimated)::text,
 lt.unmatched_actual::text,lt.ambiguous_actual::text,lt.unmatched_lines,lt.ambiguous_lines
from periods p join estimates e using(provider,period_start,period_end)
join line_totals lt using(provider,period_start,period_end)
order by p.period_start desc,p.provider asc limit 100;
$$;
revoke all on function public.get_ai_invoice_request_reconciliation_v2(text) from public,anon,authenticated;
grant execute on function public.get_ai_invoice_request_reconciliation_v2(text) to service_role;
