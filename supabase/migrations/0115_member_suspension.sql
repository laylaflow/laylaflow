-- Member suspension: the schema has always allowed status 'suspended'
-- (0001), both auth paths require an active membership (JWT in
-- extractAuthContext, API tokens in verifyApiToken), but no code could ever
-- set the status. This migration provides the actor-bound transition so an
-- owner/admin can suspend and reactivate members without touching SQL.
--
-- Rules mirror the removal RPCs (0013): the actor must be an active
-- owner/admin of the same organization, nobody changes their own status, only
-- an owner may suspend or reactivate another owner, and the transition is
-- idempotent for an already-satisfied status.

create or replace function public.set_organization_member_status(
  p_org_id text,
  p_actor_user_id uuid,
  p_user_id uuid,
  p_status text
)
returns organization_members
language plpgsql
security definer
set search_path = public
as $$
declare
  actor_role text;
  saved organization_members%rowtype;
begin
  if p_status not in ('active','suspended') then raise exception 'Invalid member status'; end if;

  select role into actor_role
  from organization_members
  where org_id = p_org_id and user_id = p_actor_user_id and status = 'active'
  for update;
  if actor_role is null then raise exception 'actor is not an active organization member'; end if;
  if actor_role not in ('owner','admin') then raise exception 'actor is not authorized'; end if;
  if p_user_id = p_actor_user_id then raise exception 'Cannot change your own status'; end if;

  select * into saved
  from organization_members
  where org_id = p_org_id and user_id = p_user_id
  for update;
  if not found then raise exception 'Member not found'; end if;
  if saved.role = 'owner' and actor_role <> 'owner' then
    raise exception 'Only the organization owner can change another owner''s status';
  end if;

  if saved.status = p_status then
    -- Idempotent: re-suspending or re-activating a member already in the
    -- requested state changes nothing.
    return saved;
  end if;

  update organization_members
  set status = p_status, updated_at = now()
  where id = saved.id
  returning * into saved;
  return saved;
end;
$$;

revoke all on function public.set_organization_member_status(text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.set_organization_member_status(text, uuid, uuid, text) to service_role;
