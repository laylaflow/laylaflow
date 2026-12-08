-- Tokens an organization has used or reserved since a given moment (the plan's monthly AI cap).
-- Same accounting as the daily budget: completed runs count what they actually used, everything else its reservation.
create or replace function public.get_ai_month_usage(p_org_id text, p_since timestamptz)
returns bigint
language sql stable security definer set search_path = public
as $$
  select coalesce(sum(case when r.status = 'completed' then coalesce(r.actual_tokens, 0) else r.reserved_tokens end), 0)::bigint
  from public.ai_budget_reservations r
  where r.org_id = p_org_id and r.created_at >= p_since;
$$;
revoke all on function public.get_ai_month_usage(text, timestamptz) from public, anon, authenticated;
grant execute on function public.get_ai_month_usage(text, timestamptz) to service_role;
