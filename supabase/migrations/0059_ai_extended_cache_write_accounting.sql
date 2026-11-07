-- Provider cache token accounting. Existing runs remain valid and unmodified.
alter table public.ai_budget_reservations
  add column if not exists cache_read_input_tokens bigint check (cache_read_input_tokens is null or cache_read_input_tokens >= 0),
  add column if not exists cache_write_5m_input_tokens bigint check (cache_write_5m_input_tokens is null or cache_write_5m_input_tokens >= 0),
  add column if not exists cache_write_1h_input_tokens bigint check (cache_write_1h_input_tokens is null or cache_write_1h_input_tokens >= 0),
  add column if not exists cache_write_30m_input_tokens bigint check (cache_write_30m_input_tokens is null or cache_write_30m_input_tokens >= 0),
  add column if not exists cache_write_12h_input_tokens bigint check (cache_write_12h_input_tokens is null or cache_write_12h_input_tokens >= 0);

create or replace function public.finalize_ai_run_cost_v3(
  p_org_id text,
  p_run_id text,
  p_actual_tokens integer,
  p_status text,
  p_input_tokens bigint default null,
  p_output_tokens bigint default null,
  p_cache_read_input_tokens bigint default null,
  p_cache_write_5m_input_tokens bigint default null,
  p_cache_write_1h_input_tokens bigint default null,
  p_cache_write_30m_input_tokens bigint default null,
  p_cache_write_12h_input_tokens bigint default null,
  p_embedding_tokens bigint default null,
  p_embedding_model text default null,
  p_estimated_cost_microusd bigint default null,
  p_pricing_catalog_version text default null,
  p_cost_status text default 'usage_incomplete'
) returns boolean
language plpgsql security definer set search_path = public
as $$
begin
  if p_status not in ('completed','failed') then raise exception 'invalid final status'; end if;
  if p_cost_status not in ('priced','unpriced_model','usage_incomplete') then raise exception 'invalid cost status'; end if;
  if p_actual_tokens is null or p_actual_tokens < 0 then raise exception 'invalid actual token count'; end if;
  if p_input_tokens is not null and p_input_tokens < 0 then raise exception 'invalid input token count'; end if;
  if p_output_tokens is not null and p_output_tokens < 0 then raise exception 'invalid output token count'; end if;
  if p_cache_read_input_tokens is not null and p_cache_read_input_tokens < 0 then raise exception 'invalid cache read token count'; end if;
  if p_cache_write_5m_input_tokens is not null and p_cache_write_5m_input_tokens < 0 then raise exception 'invalid 5m cache write token count'; end if;
  if p_cache_write_1h_input_tokens is not null and p_cache_write_1h_input_tokens < 0 then raise exception 'invalid 1h cache write token count'; end if;
  if p_cache_write_30m_input_tokens is not null and p_cache_write_30m_input_tokens < 0 then raise exception 'invalid 30m cache write token count'; end if;
  if p_cache_write_12h_input_tokens is not null and p_cache_write_12h_input_tokens < 0 then raise exception 'invalid 12h cache write token count'; end if;
  if p_embedding_tokens is not null and p_embedding_tokens < 0 then raise exception 'invalid embedding token count'; end if;
  if p_estimated_cost_microusd is not null and p_estimated_cost_microusd < 0 then raise exception 'invalid estimated cost'; end if;
  if p_cost_status <> 'priced' and p_estimated_cost_microusd is not null then raise exception 'unpriced runs cannot persist a numeric cost'; end if;
  if p_cost_status = 'priced' and p_estimated_cost_microusd is null then raise exception 'priced runs require a numeric cost'; end if;
  update public.ai_budget_reservations
    set status = p_status,
        actual_tokens = case when p_status = 'completed' then p_actual_tokens else null end,
        input_tokens = case when p_status = 'completed' then p_input_tokens else null end,
        output_tokens = case when p_status = 'completed' then p_output_tokens else null end,
        cache_read_input_tokens = case when p_status = 'completed' then p_cache_read_input_tokens else null end,
        cache_write_5m_input_tokens = case when p_status = 'completed' then p_cache_write_5m_input_tokens else null end,
        cache_write_1h_input_tokens = case when p_status = 'completed' then p_cache_write_1h_input_tokens else null end,
        cache_write_30m_input_tokens = case when p_status = 'completed' then p_cache_write_30m_input_tokens else null end,
        cache_write_12h_input_tokens = case when p_status = 'completed' then p_cache_write_12h_input_tokens else null end,
        embedding_tokens = case when p_status = 'completed' then p_embedding_tokens else null end,
        embedding_model = case when p_status = 'completed' then p_embedding_model else null end,
        estimated_cost_microusd = case when p_status = 'completed' and p_cost_status = 'priced' then p_estimated_cost_microusd else null end,
        pricing_catalog_version = p_pricing_catalog_version,
        cost_status = case when p_status = 'completed' then p_cost_status else 'usage_incomplete' end,
        finalized_at = now()
    where run_id = p_run_id and org_id = p_org_id and status = 'reserved';
  return found;
end;
$$;
revoke all on function public.finalize_ai_run_cost_v3(text,text,integer,text,bigint,bigint,bigint,bigint,bigint,bigint,bigint,bigint,text,bigint,text,text) from public, anon, authenticated;
grant execute on function public.finalize_ai_run_cost_v3(text,text,integer,text,bigint,bigint,bigint,bigint,bigint,bigint,bigint,bigint,text,bigint,text,text) to service_role;
