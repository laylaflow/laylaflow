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
  add column if not exists pending_settlement_at timestamptz;

create index if not exists idx_ai_budget_pending_settlement
  on public.ai_budget_reservations (pending_settlement_at, created_at)
  where status = 'reserved' and pending_status is not null;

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
begin
  if p_status not in ('completed','failed') then
    raise exception 'invalid pending AI settlement status';
  end if;
  if p_actual_tokens is null or p_actual_tokens < 0 then
    raise exception 'invalid pending AI token count';
  end if;
  if p_usage is null or jsonb_typeof(p_usage) <> 'object' then
    raise exception 'pending AI usage must be a JSON object';
  end if;

  update public.ai_budget_reservations
    set pending_status = p_status,
        pending_actual_tokens = p_actual_tokens,
        pending_usage = p_usage,
        pending_settlement_at = now()
    where org_id = p_org_id
      and run_id = p_run_id
      and status = 'reserved'
      and (
        pending_status is null
        or (
          pending_status = p_status
          and pending_actual_tokens = p_actual_tokens
          and pending_usage = p_usage
        )
      );
  if found then return true; end if;

  -- Concurrent or repeated finalizers are idempotent only for the exact same
  -- pending snapshot. Different settlement evidence must never overwrite it.
  select pending_status, pending_actual_tokens, pending_usage
    into v_existing
    from public.ai_budget_reservations
    where org_id = p_org_id and run_id = p_run_id;
  return found
    and v_existing.pending_status = p_status
    and v_existing.pending_actual_tokens = p_actual_tokens
    and v_existing.pending_usage = p_usage;
end;
$$;

revoke all on function public.record_ai_run_pending_settlement(text,text,text,integer,jsonb)
  from public, anon, authenticated;
grant execute on function public.record_ai_run_pending_settlement(text,text,text,integer,jsonb)
  to service_role;

comment on column public.ai_budget_reservations.pending_usage is
  'Sanitized usage counters, pricing dimensions and provider request IDs retained for settlement recovery; never prompts or provider response bodies.';
