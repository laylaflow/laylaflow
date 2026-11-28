-- Marks agent action proposals as expired once their expires_at has passed.
-- Until now a pending proposal only became "expired" when somebody tried to decide it, and an approved
-- proposal that was never executed stayed "approved" forever. Claim/execute already refuse expired
-- proposals ("proposal_expired"), so this only makes the stored status match reality.
-- Only proposals that never started executing are touched (execution_status = 'not_started'); rows locked by
-- a decision or claim in flight are skipped (SKIP LOCKED), so this can never race them.
create or replace function public.expire_agent_action_proposals(p_limit integer default 500)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  expired_pending integer := 0;
  expired_approved integer := 0;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  with due as (
    select id, status from public.agent_action_proposals
     where status in ('pending','approved') and execution_status = 'not_started' and expires_at <= now()
     order by expires_at asc
     limit greatest(1, least(coalesce(p_limit, 500), 5000))
     for update skip locked
  ), upd as (
    update public.agent_action_proposals p set status = 'expired', updated_at = now()
      from due where p.id = due.id returning due.status as old_status
  )
  select count(*) filter (where old_status = 'pending'), count(*) filter (where old_status = 'approved')
    into expired_pending, expired_approved from upd;
  return jsonb_build_object('pending', expired_pending, 'approved', expired_approved);
end; $$;
revoke all on function public.expire_agent_action_proposals(integer) from public, anon, authenticated;
grant execute on function public.expire_agent_action_proposals(integer) to service_role;
