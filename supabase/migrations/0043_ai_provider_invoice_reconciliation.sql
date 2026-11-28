-- Actual provider invoice facts are stored separately from per-run catalog estimates.
-- Invoice line amounts are normalized USD micro-dollars; credits may be negative.
create table if not exists public.ai_provider_invoice_lines (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id) on delete cascade,
  provider text not null check (provider ~ '^[a-z][a-z0-9_-]{1,39}$'),
  invoice_id text not null check (char_length(invoice_id) between 1 and 120),
  line_item_id text not null check (char_length(line_item_id) between 1 and 160),
  period_start timestamptz not null,
  period_end timestamptz not null,
  currency text not null default 'USD' check (currency = 'USD'),
  amount_microusd bigint not null check (amount_microusd between -1000000000000000 and 1000000000000000),
  model text check (model is null or char_length(model) <= 200),
  usage_type text check (usage_type is null or char_length(usage_type) <= 200),
  quantity numeric(24,6) check (quantity is null or quantity >= 0),
  unit text check (unit is null or char_length(unit) <= 40),
  imported_by uuid references auth.users(id) on delete set null,
  imported_at timestamptz not null default now(),
  check (period_end > period_start),
  unique (org_id, provider, invoice_id, line_item_id)
);
create index if not exists idx_ai_provider_invoice_org_period
  on public.ai_provider_invoice_lines (org_id, period_start desc, provider);
alter table public.ai_provider_invoice_lines enable row level security;
revoke all on public.ai_provider_invoice_lines from anon, authenticated;
grant all on public.ai_provider_invoice_lines to service_role;

create or replace function public.import_ai_provider_invoice_lines(p_org_id text, p_imported_by uuid, p_lines jsonb)
returns table(imported_count integer, duplicate_count integer)
language plpgsql security definer set search_path = public
as $$
declare v_line jsonb; v_imported integer := 0; v_duplicates integer := 0; v_count integer := 0; v_rows integer;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then raise exception 'invoice lines must be an array'; end if;
  v_count := jsonb_array_length(p_lines);
  if v_count < 1 or v_count > 5000 then raise exception 'invoice import must contain 1–5000 lines'; end if;
  if not exists (select 1 from public.organizations where id = p_org_id) then raise exception 'organization not found'; end if;
  for v_line in select value from jsonb_array_elements(p_lines) loop
    if coalesce(v_line->>'provider','') !~ '^[a-z][a-z0-9_-]{1,39}$'
      or coalesce(v_line->>'invoice_id','') = '' or char_length(v_line->>'invoice_id') > 120
      or coalesce(v_line->>'line_item_id','') = '' or char_length(v_line->>'line_item_id') > 160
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
    insert into public.ai_provider_invoice_lines (
      org_id, provider, invoice_id, line_item_id, period_start, period_end, currency,
      amount_microusd, model, usage_type, quantity, unit, imported_by
    ) values (
      p_org_id, v_line->>'provider', v_line->>'invoice_id', v_line->>'line_item_id',
      (v_line->>'period_start')::timestamptz, (v_line->>'period_end')::timestamptz, 'USD',
      (v_line->>'amount_microusd')::bigint, nullif(v_line->>'model',''), nullif(v_line->>'usage_type',''),
      nullif(v_line->>'quantity','')::numeric, nullif(v_line->>'unit',''), p_imported_by
    ) on conflict (org_id, provider, invoice_id, line_item_id) do nothing;
    get diagnostics v_rows = row_count;
    if v_rows = 1 then v_imported := v_imported + 1; else v_duplicates := v_duplicates + 1; end if;
  end loop;
  return query select v_imported, v_duplicates;
end;
$$;
revoke all on function public.import_ai_provider_invoice_lines(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.import_ai_provider_invoice_lines(text, uuid, jsonb) to service_role;

create or replace function public.get_ai_invoice_reconciliation(p_org_id text)
returns table(
  provider text, period_start timestamptz, period_end timestamptz,
  invoice_count bigint, line_count bigint, actual_cost_microusd bigint,
  estimated_cost_microusd bigint, variance_microusd bigint, unpriced_runs bigint
)
language sql stable security definer set search_path = public
as $$
  with actual as (
    select l.provider, l.period_start, l.period_end,
      count(distinct l.invoice_id) as invoice_count, count(*) as line_count,
      sum(l.amount_microusd)::bigint as actual_cost_microusd
    from public.ai_provider_invoice_lines l
    where l.org_id = p_org_id
    group by l.provider, l.period_start, l.period_end
  ), estimates as (
    select a.provider, a.period_start, a.period_end,
      coalesce(sum(r.estimated_cost_microusd) filter (where r.cost_status = 'priced' and r.status = 'completed'), 0)::bigint as estimated_cost_microusd,
      count(r.run_id) filter (where r.run_id is not null and coalesce(r.cost_status, 'usage_incomplete') <> 'priced')::bigint as unpriced_runs
    from actual a
    left join public.ai_budget_reservations r
      on r.org_id = p_org_id and lower(r.provider) = lower(a.provider)
      and r.created_at >= a.period_start and r.created_at < a.period_end
    group by a.provider, a.period_start, a.period_end
  )
  select a.provider, a.period_start, a.period_end, a.invoice_count, a.line_count,
    a.actual_cost_microusd, e.estimated_cost_microusd,
    (a.actual_cost_microusd - e.estimated_cost_microusd)::bigint as variance_microusd,
    e.unpriced_runs
  from actual a join estimates e using (provider, period_start, period_end)
  order by a.period_start desc, a.provider asc
  limit 100;
$$;
revoke all on function public.get_ai_invoice_reconciliation(text) from public, anon, authenticated;
grant execute on function public.get_ai_invoice_reconciliation(text) to service_role;
comment on table public.ai_provider_invoice_lines is 'Actual normalized USD provider invoice line items. Kept separate from estimated per-run catalog costs; only import AI usage-related invoice lines for meaningful reconciliation.';
