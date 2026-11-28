-- Allow an owner/admin to withdraw an approved agent action before any provider
-- execution is claimed. The row lock is shared with the execution-claim RPC, so
-- revocation and execution have a single winner under concurrency.
alter table public.agent_action_execution_events
  drop constraint if exists agent_action_execution_events_event_type_check;
alter table public.agent_action_execution_events
  add constraint agent_action_execution_events_event_type_check
  check (event_type in ('claimed','succeeded','failed','unknown','interrupted','revoked'));

comment on table public.agent_action_execution_events is
  'Append-only metadata ledger for agent proposal revocation and execution; contains no action arguments, provider responses, prompts, or credentials.';

create or replace function public.revoke_agent_action_proposal(
  p_proposal_id uuid,
  p_org_id text,
  p_actor_id uuid,
  p_expected_payload_sha256 text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  proposal_row public.agent_action_proposals%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  if p_actor_id is null then
    return jsonb_build_object('error', 'invalid_actor');
  end if;

  -- This lock is the same lock acquired by claim_agent_action_proposal_execution.
  -- Whichever operation commits first wins; no provider call can start after revoke.
  select * into proposal_row
    from public.agent_action_proposals
   where id = p_proposal_id and org_id = p_org_id
   for update;

  if not found then
    return jsonb_build_object('error', 'proposal_not_found');
  end if;
  if proposal_row.status <> 'approved' then
    return jsonb_build_object('error', 'proposal_not_approved', 'status', proposal_row.status);
  end if;
  if proposal_row.execution_status <> 'not_started' then
    return jsonb_build_object('error', 'execution_already_claimed', 'execution_status', proposal_row.execution_status);
  end if;
  if proposal_row.expires_at <= now() then
    update public.agent_action_proposals
       set status = 'expired', updated_at = now()
     where id = proposal_row.id and status = 'approved' and execution_status = 'not_started';
    return jsonb_build_object('error', 'proposal_expired');
  end if;
  if p_expected_payload_sha256 is null
     or p_expected_payload_sha256 !~ '^[a-f0-9]{64}$'
     or proposal_row.payload_sha256 <> p_expected_payload_sha256 then
    return jsonb_build_object('error', 'payload_hash_mismatch');
  end if;

  update public.agent_action_proposals
     set status = 'cancelled', updated_at = now()
   where id = proposal_row.id
     and org_id = p_org_id
     and status = 'approved'
     and execution_status = 'not_started'
   returning * into proposal_row;

  if proposal_row.id is null then
    return jsonb_build_object('error', 'proposal_not_revokeable');
  end if;

  insert into public.agent_action_execution_events(
    proposal_id, org_id, event_type, actor_id, payload_sha256, result_code
  ) values (
    proposal_row.id, p_org_id, 'revoked', p_actor_id,
    proposal_row.payload_sha256, 'PROPOSAL_REVOKED'
  );

  return jsonb_build_object(
    'id', proposal_row.id,
    'status', proposal_row.status,
    'payload_sha256', proposal_row.payload_sha256,
    'revoked_at', now(),
    'execution_started', false
  );
end;
$$;

revoke all on function public.revoke_agent_action_proposal(uuid,text,uuid,text) from public, anon, authenticated;
grant execute on function public.revoke_agent_action_proposal(uuid,text,uuid,text) to service_role;
