-- Reviewers may correct a pending agent action before approving it. An edit
-- replaces the immutable payload, computes the new hash on the server, keeps the
-- proposal pending, and clears any earlier review. The reviewer must then approve
-- the edited hash, so the approved bytes are always the bytes that will run.

alter table public.agent_action_proposals
  add column if not exists edited_by uuid,
  add column if not exists edited_at timestamptz,
  add column if not exists edit_count integer not null default 0 check (edit_count >= 0);

create or replace function public.edit_agent_action_proposal(
  p_proposal_id uuid,
  p_org_id text,
  p_editor_id uuid,
  p_expected_payload_sha256 text,
  p_new_action_payload jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  proposal_row public.agent_action_proposals%rowtype;
  new_sha256 text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  if p_editor_id is null then return jsonb_build_object('error','editor_required'); end if;
  if p_new_action_payload is null or jsonb_typeof(p_new_action_payload) <> 'object'
     or jsonb_typeof(p_new_action_payload->'arguments') <> 'object' then
    return jsonb_build_object('error','invalid_payload');
  end if;
  if pg_column_size(p_new_action_payload) > 65536 then return jsonb_build_object('error','payload_too_large'); end if;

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

  -- Same hash rule as the proposal insert: sha256 of the payload's jsonb text.
  new_sha256 := encode(extensions.digest(convert_to(p_new_action_payload::text, 'UTF8'), 'sha256'), 'hex');
  if new_sha256 = proposal_row.payload_sha256 then
    return jsonb_build_object('error','payload_unchanged');
  end if;

  update public.agent_action_proposals
    set action_payload = p_new_action_payload,
        payload_sha256 = new_sha256,
        edited_by = p_editor_id,
        edited_at = now(),
        edit_count = edit_count + 1,
        reviewed_by = null,
        reviewed_at = null,
        review_note = null,
        self_approved = false,
        updated_at = now()
    where id = proposal_row.id;

  return jsonb_build_object('id', proposal_row.id, 'status', 'pending',
    'payload_sha256', new_sha256, 'edit_count', proposal_row.edit_count + 1,
    'execution_started', false);
exception when unique_violation then
  return jsonb_build_object('error','payload_duplicate');
end;
$$;

revoke all on function public.edit_agent_action_proposal(uuid,text,uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.edit_agent_action_proposal(uuid,text,uuid,text,jsonb) to service_role;
