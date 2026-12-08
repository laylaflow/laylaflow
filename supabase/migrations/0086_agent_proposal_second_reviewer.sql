-- A different person must approve an agent action proposal than the person whose agent run proposed it,
-- unless no other active owner or admin exists (then it is allowed and recorded as self_approved).
-- Same rule as workflow approvals (migration 0073). Rejecting is always allowed. It is checked when someone
-- approves, so proposals already waiting are covered too.
alter table public.agent_action_proposals add column if not exists self_approved boolean not null default false;
comment on column public.agent_action_proposals.self_approved is 'True when the person whose agent run proposed this action approved it because no other active owner or admin existed.';

create or replace function public.resolve_agent_action_proposal(
  p_proposal_id uuid, p_org_id text, p_reviewer_id uuid,
  p_status text, p_expected_payload_sha256 text, p_review_note text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  proposal_row public.agent_action_proposals%rowtype;
  self_flag boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  if p_status is null or p_status not in ('approved','rejected') then return jsonb_build_object('error','invalid_status'); end if;
  select * into proposal_row from public.agent_action_proposals
    where id = p_proposal_id and org_id = p_org_id for update;
  if not found then return jsonb_build_object('error','proposal_not_found'); end if;
  if proposal_row.status <> 'pending' then return jsonb_build_object('error','proposal_not_pending','status',proposal_row.status); end if;
  if proposal_row.expires_at <= now() then
    update public.agent_action_proposals set status='expired', updated_at=now()
      where id=proposal_row.id and status='pending';
    return jsonb_build_object('error','proposal_expired');
  end if;
  if p_expected_payload_sha256 is null or p_expected_payload_sha256 !~ '^[a-f0-9]{64}$'
     or proposal_row.payload_sha256 <> p_expected_payload_sha256 then
    return jsonb_build_object('error','payload_hash_mismatch');
  end if;
  if p_status = 'approved' and proposal_row.requested_by = p_reviewer_id then
    if exists (
      select 1 from public.organization_members m
      where m.org_id = p_org_id and m.status = 'active' and m.role in ('owner','admin') and m.user_id <> p_reviewer_id
    ) then
      return jsonb_build_object('error','different_reviewer_required');
    end if;
    self_flag := true;
  end if;
  update public.agent_action_proposals set status=p_status, reviewed_by=p_reviewer_id,
    review_note=left(coalesce(p_review_note,''),2000), reviewed_at=now(), updated_at=now(),
    self_approved = (p_status = 'approved' and self_flag)
    where id=proposal_row.id returning * into proposal_row;
  -- Intentionally no provider call or queue publication here.
  return jsonb_build_object('id',proposal_row.id,'status',proposal_row.status,
    'payload_sha256',proposal_row.payload_sha256,'reviewed_at',proposal_row.reviewed_at,
    'self_approved',proposal_row.self_approved,'execution_started',false);
end; $$;
revoke all on function public.resolve_agent_action_proposal(uuid,text,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.resolve_agent_action_proposal(uuid,text,uuid,text,text,text) to service_role;
