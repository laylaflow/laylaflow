-- Revoked permissions invalidate outstanding authorizations (master brief, Workstream 5).
-- Execution now also requires the approving reviewer to still be an active owner or admin of the organization.
-- Rollback: re-apply migration 0090, which restores the previous claim function.
create or replace function public.claim_agent_action_proposal_execution(
  p_proposal_id uuid, p_org_id text, p_executor_id uuid, p_expected_payload_sha256 text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  proposal_row public.agent_action_proposals%rowtype;
  project_org text;
  credential_row record;
  actual_hash text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  select * into proposal_row from public.agent_action_proposals
    where id = p_proposal_id and org_id = p_org_id for update;
  if proposal_row.id is null then return jsonb_build_object('error','proposal_not_found'); end if;
  if proposal_row.status <> 'approved' then return jsonb_build_object('error','proposal_not_approved'); end if;
  if proposal_row.expires_at <= now() then return jsonb_build_object('error','proposal_expired'); end if;
  if proposal_row.payload_sha256 <> p_expected_payload_sha256 then return jsonb_build_object('error','payload_hash_mismatch'); end if;
  actual_hash := encode(extensions.digest(convert_to(proposal_row.action_payload::text, 'UTF8'), 'sha256'), 'hex');
  if actual_hash <> proposal_row.payload_sha256 then return jsonb_build_object('error','payload_integrity_failure'); end if;
  if proposal_row.execution_status <> 'not_started' then
    return jsonb_build_object('error','execution_already_claimed','execution_status',proposal_row.execution_status);
  end if;
  -- Approval is only as good as the approver's authority NOW. If the reviewer who approved this action has since
  -- been removed, suspended or demoted below owner/admin, the approval no longer counts. Refused before anything
  -- changes, so the proposal can be revoked or proposed again. A missing reviewer fails closed.
  if proposal_row.reviewed_by is null or not exists (
    select 1 from public.organization_members m
    where m.org_id = p_org_id and m.user_id = proposal_row.reviewed_by
      and m.status = 'active' and m.role in ('owner','admin')
  ) then
    return jsonb_build_object('error','approver_not_authorized');
  end if;
  -- Second person at the execute step: whoever's agent run proposed this action cannot be the one who runs it
  -- while another active owner or admin exists. Checked before anything changes, so a refusal leaves the
  -- proposal claimable by someone else. A lone owner/admin may run their own.
  if proposal_row.requested_by = p_executor_id and exists (
    select 1 from public.organization_members m
    where m.org_id = p_org_id and m.status = 'active' and m.role in ('owner','admin') and m.user_id <> p_executor_id
  ) then
    return jsonb_build_object('error','different_executor_required');
  end if;
  select org_id into project_org from public.projects where id = proposal_row.project_id;
  if project_org is null or project_org <> p_org_id then return jsonb_build_object('error','project_scope_mismatch'); end if;
  select id, project_id, integration_id, is_valid into credential_row
    from public.credentials where id = proposal_row.credential_id and project_id = proposal_row.project_id
      and integration_id = proposal_row.integration_id and is_valid = true;
  if credential_row.id is null then return jsonb_build_object('error','credential_scope_mismatch'); end if;
  update public.agent_action_proposals set execution_status='running', execution_attempted_at=now(),
    execution_started_by=p_executor_id, execution_result_code=null, execution_duration_ms=null,
    execution_finished_at=null, updated_at=now()
    where id=proposal_row.id;
  insert into public.agent_action_execution_events(proposal_id,org_id,event_type,actor_id,payload_sha256,result_code)
    values(proposal_row.id,p_org_id,'claimed',p_executor_id,proposal_row.payload_sha256,'EXECUTION_CLAIMED');
  return jsonb_build_object('id',proposal_row.id,'org_id',proposal_row.org_id,
    'project_id',proposal_row.project_id,'run_id',proposal_row.run_id,
    'integration_id',proposal_row.integration_id,'credential_id',proposal_row.credential_id,
    'operation',proposal_row.operation,'action_payload',proposal_row.action_payload,
    'payload_sha256',proposal_row.payload_sha256,'execution_status','running');
end; $$;
revoke all on function public.claim_agent_action_proposal_execution(uuid,text,uuid,text) from public, anon, authenticated;
grant execute on function public.claim_agent_action_proposal_execution(uuid,text,uuid,text) to service_role;
