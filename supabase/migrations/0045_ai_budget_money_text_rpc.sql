-- Keep monetary aggregates exact across PostgREST JSON. JSON numeric values are
-- parsed as IEEE-754 Number in JavaScript, so monetary values are returned as
-- base-10 text while token counts remain bounded integer fields.
drop function if exists public.get_ai_budget_usage(text);
create function public.get_ai_budget_usage(p_org_id text)
returns table(
  daily_token_limit bigint,
  used_tokens bigint,
  remaining_tokens bigint,
  estimated_cost_microusd text,
  priced_runs bigint,
  unpriced_runs bigint
)
language plpgsql security definer set search_path = public
as $$
declare
  v_limit bigint;
  v_used bigint;
  v_cost numeric;
  v_priced bigint;
  v_unpriced bigint;
begin
  insert into public.org_ai_budgets (org_id) values (p_org_id) on conflict (org_id) do nothing;
  select b.daily_token_limit into v_limit from public.org_ai_budgets b where b.org_id = p_org_id;
  select
    coalesce(sum(case when r.status = 'completed' then coalesce(r.actual_tokens, 0) else r.reserved_tokens end), 0),
    coalesce(sum(case when r.status = 'completed' and r.cost_status = 'priced' then r.estimated_cost_microusd::numeric else 0::numeric end), 0::numeric),
    count(*) filter (where r.status = 'completed' and r.cost_status = 'priced'),
    count(*) filter (where r.cost_status <> 'priced')
  into v_used, v_cost, v_priced, v_unpriced
  from public.ai_budget_reservations r
  where r.org_id = p_org_id
    and r.created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  return query select v_limit, v_used, greatest(0, v_limit - v_used), v_cost::text, v_priced, v_unpriced;
end;
$$;
revoke all on function public.get_ai_budget_usage(text) from public, anon, authenticated;
grant execute on function public.get_ai_budget_usage(text) to service_role;

create or replace function public.get_ai_budget_recent_usage(p_org_id text, p_since timestamptz)
returns table(
  run_id text,
  status text,
  reserved_tokens integer,
  actual_tokens integer,
  created_at timestamptz,
  finalized_at timestamptz,
  operation text,
  provider text,
  model text,
  input_tokens bigint,
  output_tokens bigint,
  cache_read_input_tokens bigint,
  cache_write_5m_input_tokens bigint,
  cache_write_1h_input_tokens bigint,
  embedding_tokens bigint,
  embedding_model text,
  estimated_cost_microusd text,
  pricing_catalog_version text,
  cost_status text
)
language sql stable security definer set search_path = public
as $$
  select r.run_id, r.status, r.reserved_tokens, r.actual_tokens, r.created_at, r.finalized_at,
    r.operation::text, r.provider::text, r.model::text,
    r.input_tokens, r.output_tokens, r.cache_read_input_tokens,
    r.cache_write_5m_input_tokens, r.cache_write_1h_input_tokens,
    r.embedding_tokens, r.embedding_model::text, r.estimated_cost_microusd::text,
    r.pricing_catalog_version::text, r.cost_status::text
  from public.ai_budget_reservations r
  where r.org_id = p_org_id and r.created_at >= p_since
  order by r.created_at desc
  limit 25;
$$;
revoke all on function public.get_ai_budget_recent_usage(text, timestamptz) from public, anon, authenticated;
grant execute on function public.get_ai_budget_recent_usage(text, timestamptz) to service_role;
