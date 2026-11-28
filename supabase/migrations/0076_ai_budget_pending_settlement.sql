-- Persist sanitized provider usage before pricing/profile lookups and final ledger settlement.
-- This lets the worker retry accounting after a provider response has returned,
-- without storing prompts, outputs, credentials, or raw provider response bodies.
alter table public.ai_budget_reservations
  add column if not exists pending_status text
    check (pending_status is null or pending_status in ('completed','failed')),
  add column if not exists pending_actual_tokens integer
    check (pending_actual_tokens is null or pending_actual_tokens >= 0),
  add column if not exists pending_usage jsonb
    check (pending_usage is null or jsonb_typeof(pending_usage) = 'object'),
  add column if not exists pending_settlement_at timestamptz,
  add column if not exists reconciliation_checked_at timestamptz not null default 'epoch'::timestamptz;

create index if not exists idx_ai_budget_pending_settlement
  on public.ai_budget_reservations (pending_settlement_at, reconciliation_checked_at)
  where status = 'reserved' and pending_status is not null;

create index if not exists idx_ai_budget_legacy_reconciliation
  on public.ai_budget_reservations (reconciliation_checked_at, created_at)
  where status = 'reserved' and pending_status is null;

create or replace function public.record_ai_run_pending_settlement(
  p_org_id text,
  p_run_id text,
  p_status text,
  p_actual_tokens integer,
  p_usage jsonb
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing record;
  v_key text;
  v_counter text;
  v_value text;
  v_pending_tokens integer;
begin
  if p_status is null or p_status not in ('completed','failed') then
    raise exception 'invalid pending AI settlement status';
  end if;
  if p_actual_tokens is null or p_actual_tokens < 0 then
    raise exception 'invalid pending AI token count';
  end if;
  if p_usage is null or jsonb_typeof(p_usage) <> 'object' then
    raise exception 'pending AI usage must be a JSON object';
  end if;
  if octet_length(p_usage::text) > 32768 then
    raise exception 'pending AI usage snapshot exceeds 32 KiB';
  end if;

  if exists (
    select 1
    from jsonb_object_keys(p_usage) as supplied(key)
    where supplied.key <> all(array[
      'inputTokens','outputTokens','embeddingTokens',
      'cacheReadInputTokens','cacheWrite5mInputTokens','cacheWrite1hInputTokens',
      'cacheWrite30mInputTokens','cacheWrite12hInputTokens','embeddingModel',
      'usageReported','providerRequestIds','pricingRegion','pricingTier',
      'pricingRateType','allowServerPricingScopeFallback'
    ])
  ) then
    raise exception 'pending AI usage contains a non-allowlisted field';
  end if;

  if not (p_usage ? 'usageReported') then
    raise exception 'pending AI usage completeness metadata is required';
  end if;
  if jsonb_typeof(p_usage->'usageReported') not in ('boolean','null') then
    raise exception 'pending AI usage completeness metadata is invalid';
  end if;
  if not (p_usage ? 'providerRequestIds') then
    raise exception 'pending AI provider request IDs are required';
  end if;
  if jsonb_typeof(p_usage->'providerRequestIds') <> 'array' then
    raise exception 'pending AI provider request IDs must be an array';
  end if;
  if jsonb_array_length(p_usage->'providerRequestIds') > 100 then
    raise exception 'pending AI provider request IDs exceed 100 entries';
  end if;
  if not (p_usage ? 'allowServerPricingScopeFallback')
    or jsonb_typeof(p_usage->'allowServerPricingScopeFallback') <> 'boolean' then
    raise exception 'pending AI pricing fallback flag is invalid';
  end if;

  foreach v_counter in array array[
    'inputTokens','outputTokens','embeddingTokens',
    'cacheReadInputTokens','cacheWrite5mInputTokens','cacheWrite1hInputTokens',
    'cacheWrite30mInputTokens','cacheWrite12hInputTokens'
  ] loop
    if p_usage ? v_counter and jsonb_typeof(p_usage->v_counter) <> 'null' then
      if jsonb_typeof(p_usage->v_counter) <> 'number' then
        raise exception 'pending AI usage counter must be numeric: %',v_counter;
      end if;
      v_value := p_usage->>v_counter;
      if v_value !~ '^[0-9]+$' then
        raise exception 'pending AI usage counter must be a non-negative integer: %',v_counter;
      end if;
      if v_value::numeric > 9007199254740991 then
        raise exception 'pending AI usage counter exceeds the safe integer range: %',v_counter;
      end if;
    end if;
  end loop;

  if exists (
    select 1
    from jsonb_array_elements(p_usage->'providerRequestIds') as request_id(value)
    where jsonb_typeof(request_id.value) <> 'string'
  ) then
    raise exception 'pending AI provider request IDs must be strings';
  end if;
  if exists (
    select 1
    from jsonb_array_elements_text(p_usage->'providerRequestIds') as request_id(value)
    where char_length(request_id.value) not between 1 and 200
      or request_id.value ~ '[[:cntrl:]]'
  ) then
    raise exception 'pending AI provider request IDs are invalid';
  end if;

  foreach v_key in array array['pricingRegion','pricingTier','pricingRateType'] loop
    if p_usage ? v_key and jsonb_typeof(p_usage->v_key) <> 'null' then
      if jsonb_typeof(p_usage->v_key) <> 'string' then
        raise exception 'pending AI pricing dimension must be text: %',v_key;
      end if;
      v_value := p_usage->>v_key;
      if char_length(v_value) not between 1 and 80 or v_value ~ '[[:cntrl:]]' then
        raise exception 'pending AI pricing dimension is invalid: %',v_key;
      end if;
    end if;
  end loop;

  if p_usage ? 'embeddingModel' and jsonb_typeof(p_usage->'embeddingModel') <> 'null' then
    if jsonb_typeof(p_usage->'embeddingModel') <> 'string' then
      raise exception 'pending AI embedding model must be text';
    end if;
    v_value := p_usage->>'embeddingModel';
    if char_length(v_value) not between 1 and 120 or v_value ~ '[[:cntrl:]]' then
      raise exception 'pending AI embedding model is invalid';
    end if;
  end if;

  -- Failed or usage-unreported calls may still have been billed. Store the
  -- original reservation rather than accepting a smaller caller-supplied total.
  select reserved_tokens into v_pending_tokens
  from public.ai_budget_reservations
  where org_id = p_org_id and run_id = p_run_id;
  if not found then return false; end if;
  if p_status <> 'failed' and coalesce(p_usage->>'usageReported','false') = 'true' then
    v_pending_tokens := p_actual_tokens;
  end if;

  update public.ai_budget_reservations
    set pending_status = p_status,
        pending_actual_tokens = v_pending_tokens,
        pending_usage = p_usage,
        pending_settlement_at = now()
    where org_id = p_org_id
      and run_id = p_run_id
      and status = 'reserved'
      and (
        pending_status is null
        or (
          pending_status = p_status
          and pending_actual_tokens = v_pending_tokens
          and pending_usage = p_usage
        )
      );
  if found then return true; end if;

  select pending_status, pending_actual_tokens, pending_usage
    into v_existing
    from public.ai_budget_reservations
    where org_id = p_org_id and run_id = p_run_id;
  return found
    and v_existing.pending_status = p_status
    and v_existing.pending_actual_tokens = v_pending_tokens
    and v_existing.pending_usage = p_usage;
end;
$$;

revoke all on function public.record_ai_run_pending_settlement(text,text,text,integer,jsonb)
  from public, anon, authenticated;
grant execute on function public.record_ai_run_pending_settlement(text,text,text,integer,jsonb)
  to service_role;

comment on column public.ai_budget_reservations.pending_usage is
  'Allowlisted sanitized usage counters, pricing dimensions and provider request IDs retained for settlement recovery; never prompts or provider response bodies.';
