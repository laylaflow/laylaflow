-- Auditable USD cost accounting for token-metered AI calls. All persisted money
-- is integer micro-USD; unknown model/usage rates remain NULL, never guessed.
alter table public.ai_budget_reservations
  add column if not exists input_tokens bigint check (input_tokens is null or input_tokens >= 0),
  add column if not exists output_tokens bigint check (output_tokens is null or output_tokens >= 0),
  add column if not exists embedding_tokens bigint check (embedding_tokens is null or embedding_tokens >= 0),
  add column if not exists embedding_model text,
  add column if not exists estimated_cost_microusd bigint check (estimated_cost_microusd is null or estimated_cost_microusd >= 0),
  add column if not exists pricing_catalog_version text,
  add column if not exists cost_status text not null default 'usage_incomplete'
    check (cost_status in ('priced','unpriced_model','usage_incomplete'));

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ai_budget_reservations_embedding_model_length_check') then
    alter table public.ai_budget_reservations add constraint ai_budget_reservations_embedding_model_length_check
      check (embedding_model is null or char_length(embedding_model) between 1 and 120);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ai_budget_reservations_pricing_version_length_check') then
    alter table public.ai_budget_reservations add constraint ai_budget_reservations_pricing_version_length_check
      check (pricing_catalog_version is null or char_length(pricing_catalog_version) between 1 and 100);
  end if;
end $$;

create index if not exists idx_ai_budget_reservations_org_cost_created
  on public.ai_budget_reservations (org_id, created_at desc, cost_status);

create or replace function public.finalize_ai_run_cost(
  p_org_id text,
  p_run_id text,
  p_actual_tokens integer,
  p_status text,
  p_input_tokens bigint default null,
  p_output_tokens bigint default null,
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
  if p_embedding_tokens is not null and p_embedding_tokens < 0 then raise exception 'invalid embedding token count'; end if;
  if p_estimated_cost_microusd is not null and p_estimated_cost_microusd < 0 then raise exception 'invalid estimated cost'; end if;
  if p_cost_status <> 'priced' and p_estimated_cost_microusd is not null then raise exception 'unpriced runs cannot persist a numeric cost'; end if;
  if p_cost_status = 'priced' and p_estimated_cost_microusd is null then raise exception 'priced runs require a numeric cost'; end if;
  update public.ai_budget_reservations
    set status = p_status,
        actual_tokens = case when p_status = 'completed' then p_actual_tokens else null end,
        input_tokens = case when p_status = 'completed' then p_input_tokens else null end,
        output_tokens = case when p_status = 'completed' then p_output_tokens else null end,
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
revoke all on function public.finalize_ai_run_cost(text,text,integer,text,bigint,bigint,bigint,text,bigint,text,text) from public, anon, authenticated;
grant execute on function public.finalize_ai_run_cost(text,text,integer,text,bigint,bigint,bigint,text,bigint,text,text) to service_role;

-- Replace the summary function to return priced cost and explicit unpriced counts.
drop function if exists public.get_ai_budget_usage(text);
create function public.get_ai_budget_usage(p_org_id text)
returns table(
  daily_token_limit bigint,
  used_tokens bigint,
  remaining_tokens bigint,
  estimated_cost_microusd bigint,
  priced_runs bigint,
  unpriced_runs bigint
)
language plpgsql security definer set search_path = public
as $$
declare v_limit bigint; v_used bigint; v_cost bigint; v_priced bigint; v_unpriced bigint;
begin
  insert into public.org_ai_budgets (org_id) values (p_org_id) on conflict (org_id) do nothing;
  select b.daily_token_limit into v_limit from public.org_ai_budgets b where b.org_id = p_org_id;
  select
    coalesce(sum(case when r.status = 'completed' then coalesce(r.actual_tokens, 0) else r.reserved_tokens end), 0),
    coalesce(sum(case when r.status = 'completed' and r.cost_status = 'priced' then r.estimated_cost_microusd else 0 end), 0),
    count(*) filter (where r.status = 'completed' and r.cost_status = 'priced'),
    count(*) filter (where r.cost_status <> 'priced')
  into v_used, v_cost, v_priced, v_unpriced
  from public.ai_budget_reservations r
  where r.org_id = p_org_id and r.created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  return query select v_limit, v_used, greatest(0, v_limit - v_used), v_cost, v_priced, v_unpriced;
end;
$$;
revoke all on function public.get_ai_budget_usage(text) from public, anon, authenticated;
grant execute on function public.get_ai_budget_usage(text) to service_role;

comment on column public.ai_budget_reservations.estimated_cost_microusd is 'Estimated standard-rate USD cost in integer micro-dollars; null unless usage and exact model price are known.';
comment on column public.ai_budget_reservations.pricing_catalog_version is 'Version of the maintained local provider pricing catalog used for the estimate.';
