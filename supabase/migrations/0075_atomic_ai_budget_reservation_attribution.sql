-- Atomically create an AI budget reservation and its non-sensitive attribution.
-- The legacy reservation RPC still owns the per-organization budget row lock;
-- this wrapper makes the reservation and attribution one database transaction.
create or replace function public.reserve_ai_run_budget_with_attribution(
  p_org_id text,
  p_run_id text,
  p_requested_tokens integer,
  p_operation text,
  p_provider text default null,
  p_model text default null
)
returns table(allowed boolean, daily_limit bigint, used_tokens bigint, remaining_tokens bigint)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reservation record;
begin
  select * into v_reservation
  from public.reserve_ai_run_budget(p_org_id, p_run_id, p_requested_tokens);

  if v_reservation.allowed is null then
    raise exception 'AI budget reservation returned no result';
  end if;

  -- Validate after the reservation call deliberately: any invalid metadata
  -- must roll back the reservation insert performed earlier in this statement.
  if p_operation is null
    or char_length(p_operation) not between 1 and 80
    or p_operation ~ '[[:cntrl:]]'
    or (p_provider is not null and (
      char_length(p_provider) not between 1 and 80 or p_provider ~ '[[:cntrl:]]'
    ))
    or (p_model is not null and (
      char_length(p_model) not between 1 and 120 or p_model ~ '[[:cntrl:]]'
    )) then
    raise exception 'invalid AI usage attribution';
  end if;

  if v_reservation.allowed then
    update public.ai_budget_reservations
      set operation = p_operation,
          provider = p_provider,
          model = p_model
      where org_id = p_org_id
        and run_id = p_run_id
        and status = 'reserved';

    if not found then
      raise exception 'AI budget reservation attribution target was not found';
    end if;
  end if;

  return query
    select v_reservation.allowed,
           v_reservation.daily_limit,
           v_reservation.used_tokens,
           v_reservation.remaining_tokens;
end;
$$;

revoke all on function public.reserve_ai_run_budget_with_attribution(text,text,integer,text,text,text)
  from public, anon, authenticated;
grant execute on function public.reserve_ai_run_budget_with_attribution(text,text,integer,text,text,text)
  to service_role;

comment on function public.reserve_ai_run_budget_with_attribution(text,text,integer,text,text,text)
  is 'Atomically reserves organization AI token budget and stores sanitized operation/provider/model attribution.';
