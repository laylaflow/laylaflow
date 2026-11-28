alter table public.ai_budget_reservations add column if not exists provider_request_ids text[] not null default '{}';
alter table public.ai_budget_reservations add constraint ai_budget_provider_request_ids_bounded check(cardinality(provider_request_ids)<=100 and octet_length(array_to_string(provider_request_ids,''))<=20000 and array_to_string(provider_request_ids,'') !~ '[[:cntrl:]]');
create index if not exists idx_ai_budget_provider_request_ids on public.ai_budget_reservations using gin(provider_request_ids);
alter table public.ai_provider_invoice_lines add column if not exists request_id text;
alter table public.ai_provider_invoice_lines add constraint ai_provider_invoice_request_id_bounded check(request_id is null or (char_length(request_id) between 1 and 200 and request_id !~ '[[:cntrl:]]'));
create index if not exists idx_ai_invoice_request_match on public.ai_provider_invoice_lines(org_id,provider,request_id) where request_id is not null;
create or replace function public.import_ai_provider_invoice_lines(p_org_id text, p_imported_by uuid, p_lines jsonb)
returns table(imported_count integer, duplicate_count integer)
language plpgsql security definer set search_path = public
as $$
declare
  v_line jsonb;
  v_imported integer := 0;
  v_duplicates integer := 0;
  v_count integer := 0;
  v_rows integer;
  v_existing public.ai_provider_invoice_lines%rowtype;
  v_provider text;
  v_invoice_id text;
  v_line_item_id text;
  v_request_id text;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_amount bigint;
  v_model text;
  v_usage_type text;
  v_quantity numeric;
  v_unit text;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then raise exception 'invoice lines must be an array'; end if;
  v_count := jsonb_array_length(p_lines);
  if v_count < 1 or v_count > 5000 then raise exception 'invoice import must contain 1–5000 lines'; end if;
  if not exists (select 1 from public.organizations where id = p_org_id) then raise exception 'organization not found'; end if;

  for v_line in select value from jsonb_array_elements(p_lines) loop
    if coalesce(v_line->>'provider','') !~ '^[a-z][a-z0-9_-]{1,39}$'
      or coalesce(v_line->>'invoice_id','') = '' or char_length(v_line->>'invoice_id') > 120
      or coalesce(v_line->>'line_item_id','') = '' or char_length(v_line->>'line_item_id') > 160
      or (coalesce(v_line->>'request_id','') <> '' and (char_length(v_line->>'request_id') > 200 or v_line->>'request_id' ~ '[[:cntrl:]]'))
      or coalesce(v_line->>'currency','') <> 'USD'
      or char_length(coalesce(v_line->>'model','')) > 200
      or char_length(coalesce(v_line->>'usage_type','')) > 200
      or char_length(coalesce(v_line->>'unit','')) > 40
      or (coalesce(v_line->>'quantity','') <> '' and ((v_line->>'quantity')::numeric < 0 or (v_line->>'quantity')::numeric > 9000000000))
      or coalesce(v_line->>'period_start','') = '' or coalesce(v_line->>'period_end','') = ''
      or (v_line->>'period_end')::timestamptz <= (v_line->>'period_start')::timestamptz
      or coalesce(v_line->>'amount_microusd','') !~ '^-?\d+$'
      or abs((v_line->>'amount_microusd')::numeric) > 1000000000000000 then
      raise exception 'invalid invoice line';
    end if;

    v_provider := v_line->>'provider';
    v_invoice_id := v_line->>'invoice_id';
    v_line_item_id := v_line->>'line_item_id';
    v_request_id := nullif(v_line->>'request_id','');
    v_period_start := (v_line->>'period_start')::timestamptz;
    v_period_end := (v_line->>'period_end')::timestamptz;
    v_amount := (v_line->>'amount_microusd')::bigint;
    v_model := nullif(v_line->>'model','');
    v_usage_type := nullif(v_line->>'usage_type','');
    v_quantity := nullif(v_line->>'quantity','')::numeric;
    v_unit := nullif(v_line->>'unit','');

    insert into public.ai_provider_invoice_lines (
      org_id, provider, invoice_id, line_item_id, request_id, period_start, period_end, currency,
      amount_microusd, model, usage_type, quantity, unit, imported_by
    ) values (
      p_org_id, v_provider, v_invoice_id, v_line_item_id, v_request_id, v_period_start, v_period_end, 'USD',
      v_amount, v_model, v_usage_type, v_quantity, v_unit, p_imported_by
    ) on conflict (org_id, provider, invoice_id, line_item_id) do nothing;
    get diagnostics v_rows = row_count;

    if v_rows = 1 then
      v_imported := v_imported + 1;
    else
      -- Compare after the conflict so concurrent identical imports remain safe.
      select * into v_existing from public.ai_provider_invoice_lines
      where org_id = p_org_id and provider = v_provider
        and invoice_id = v_invoice_id and line_item_id = v_line_item_id
      for key share;
      if not found
        or v_existing.request_id is distinct from v_request_id
        or v_existing.period_start is distinct from v_period_start
        or v_existing.period_end is distinct from v_period_end
        or v_existing.currency is distinct from 'USD'
        or v_existing.amount_microusd is distinct from v_amount
        or v_existing.model is distinct from v_model
        or v_existing.usage_type is distinct from v_usage_type
        or v_existing.quantity is distinct from v_quantity
        or v_existing.unit is distinct from v_unit then
        raise exception 'invoice line identity conflict for provider %, invoice %, line %; use a new line item ID or a credit/adjustment line', v_provider, v_invoice_id, v_line_item_id;
      end if;
      v_duplicates := v_duplicates + 1;
    end if;
  end loop;

  return query select v_imported, v_duplicates;
end;
$$;
revoke all on function public.import_ai_provider_invoice_lines(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.import_ai_provider_invoice_lines(text, uuid, jsonb) to service_role;


create or replace function public.get_ai_invoice_request_reconciliation(p_org_id text)
returns table(provider text,period_start timestamptz,period_end timestamptz,invoice_count bigint,line_count bigint,actual_cost_microusd text,estimated_cost_microusd text,variance_microusd text,unpriced_runs bigint,matched_actual_microusd text,unallocated_actual_microusd text,matched_request_lines bigint,unallocated_request_lines bigint,matched_estimated_microusd text,unmatched_estimated_microusd text)
language sql stable security definer set search_path=public as $$
with periods as (
 select provider,period_start,period_end,count(distinct invoice_id)::bigint invoice_count,count(*)::bigint line_count,sum(amount_microusd)::numeric actual from public.ai_provider_invoice_lines where org_id=p_org_id group by provider,period_start,period_end
), matches as (
 select l.id,l.provider,l.period_start,l.period_end,l.amount_microusd,count(r.run_id)::bigint match_count,min(r.run_id::text) filter(where r.run_id is not null) run_id
 from public.ai_provider_invoice_lines l left join public.ai_budget_reservations r on r.org_id=l.org_id and lower(r.provider)=lower(l.provider) and l.request_id is not null and l.request_id=any(coalesce(r.provider_request_ids,'{}'::text[])) and r.created_at>=l.period_start and r.created_at<l.period_end
 where l.org_id=p_org_id group by l.id,l.provider,l.period_start,l.period_end,l.amount_microusd
), line_totals as (
 select provider,period_start,period_end,coalesce(sum(amount_microusd) filter(where match_count=1),0)::numeric matched_actual,coalesce(sum(amount_microusd) filter(where match_count<>1),0)::numeric unallocated_actual,count(*) filter(where match_count=1)::bigint matched_lines,count(*) filter(where match_count<>1)::bigint unallocated_lines from matches group by provider,period_start,period_end
), matched_runs as (
 select distinct provider,period_start,period_end,run_id from matches where match_count=1 and run_id is not null
), estimates as (
 select p.provider,p.period_start,p.period_end,coalesce(sum(r.estimated_cost_microusd) filter(where r.cost_status='priced' and r.status='completed'),0)::numeric estimated,count(r.run_id) filter(where r.run_id is not null and coalesce(r.cost_status,'usage_incomplete')<>'priced')::bigint unpriced,coalesce(sum(r.estimated_cost_microusd) filter(where r.cost_status='priced' and r.status='completed' and mr.run_id is not null),0)::numeric matched_estimated
 from periods p left join public.ai_budget_reservations r on r.org_id=p_org_id and lower(r.provider)=lower(p.provider) and r.created_at>=p.period_start and r.created_at<p.period_end
 left join matched_runs mr on mr.provider=p.provider and mr.period_start=p.period_start and mr.period_end=p.period_end and mr.run_id=r.run_id::text group by p.provider,p.period_start,p.period_end
)
select p.provider,p.period_start,p.period_end,p.invoice_count,p.line_count,p.actual::text,e.estimated::text,(p.actual-e.estimated)::text,e.unpriced,lt.matched_actual::text,lt.unallocated_actual::text,lt.matched_lines,lt.unallocated_lines,e.matched_estimated::text,(e.estimated-e.matched_estimated)::text
from periods p join estimates e using(provider,period_start,period_end) join line_totals lt using(provider,period_start,period_end) order by p.period_start desc,p.provider asc limit 100;
$$;
revoke all on function public.get_ai_invoice_request_reconciliation(text) from public,anon,authenticated;
grant execute on function public.get_ai_invoice_request_reconciliation(text) to service_role;