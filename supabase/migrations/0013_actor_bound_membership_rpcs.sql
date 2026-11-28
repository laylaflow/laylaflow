-- Bind sensitive membership SECURITY DEFINER RPCs to the authenticated actor.
-- The service role is the only caller, but the database still verifies that
-- the actor is an authorized member before mutating membership state.

drop function if exists public.update_organization_member_role(text, uuid, text);
drop function if exists public.update_organization_member_role(text, uuid, uuid, text);
drop function if exists public.remove_organization_member(text, uuid);
drop function if exists public.remove_organization_member(text, uuid, uuid);

create or replace function public.update_organization_member_role(
  p_org_id text,
  p_actor_user_id uuid,
  p_user_id uuid,
  p_role text
)
returns organization_members
language plpgsql
security definer
set search_path = public
as $$
declare
  actor organization_members%rowtype;
  target organization_members%rowtype;
  saved organization_members%rowtype;
begin
  if p_role not in ('owner','admin','member') then raise exception 'invalid member role'; end if;

  select * into actor from organization_members
  where org_id = p_org_id and user_id = p_actor_user_id and status = 'active'
  for update;
  if not found then raise exception 'actor is not an active organization member'; end if;
  if actor.role not in ('owner','admin') then raise exception 'actor is not authorized'; end if;
  if p_user_id = p_actor_user_id then raise exception 'cannot change your own role'; end if;

  select * into target from organization_members
  where org_id = p_org_id and user_id = p_user_id
  for update;
  if not found then raise exception 'member not found'; end if;

  if target.role = 'owner' and actor.role <> 'owner' then raise exception 'only owner may modify an owner'; end if;
  if p_role = 'owner' and actor.role <> 'owner' then raise exception 'only owner may grant owner role'; end if;
  if target.role = 'owner' and p_role <> 'owner' then
    if (select count(*) from organization_members where org_id = p_org_id and role = 'owner' and status = 'active') <= 1 then
      raise exception 'organization must retain at least one active owner';
    end if;
  end if;

  update organization_members set role = p_role, updated_at = now()
  where id = target.id returning * into saved;

  update profiles set role = p_role, updated_at = now()
  where id = p_user_id and org_id = p_org_id;
  return saved;
end;
$$;

create or replace function public.remove_organization_member(
  p_org_id text,
  p_actor_user_id uuid,
  p_user_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  actor organization_members%rowtype;
  target organization_members%rowtype;
begin
  select * into actor from organization_members
  where org_id = p_org_id and user_id = p_actor_user_id and status = 'active'
  for update;
  if not found then raise exception 'actor is not an active organization member'; end if;
  if actor.role not in ('owner','admin') then raise exception 'actor is not authorized'; end if;
  if p_user_id = p_actor_user_id then raise exception 'cannot remove yourself'; end if;

  select * into target from organization_members
  where org_id = p_org_id and user_id = p_user_id
  for update;
  if not found then raise exception 'member not found'; end if;
  if target.role = 'owner' and actor.role <> 'owner' then raise exception 'only owner may remove an owner'; end if;
  if target.role = 'owner' and target.status = 'active' then
    if (select count(*) from organization_members where org_id = p_org_id and role = 'owner' and status = 'active') <= 1 then
      raise exception 'organization must retain at least one active owner';
    end if;
  end if;

  delete from organization_members where id = target.id;
  update profiles set org_id = null, role = 'member', updated_at = now()
  where id = p_user_id and org_id = p_org_id;
  return true;
end;
$$;

revoke all on function public.update_organization_member_role(text, uuid, uuid, text) from public;
revoke all on function public.update_organization_member_role(text, uuid, uuid, text) from anon;
revoke all on function public.update_organization_member_role(text, uuid, uuid, text) from authenticated;
grant execute on function public.update_organization_member_role(text, uuid, uuid, text) to service_role;

revoke all on function public.remove_organization_member(text, uuid, uuid) from public;
revoke all on function public.remove_organization_member(text, uuid, uuid) from anon;
revoke all on function public.remove_organization_member(text, uuid, uuid) from authenticated;
grant execute on function public.remove_organization_member(text, uuid, uuid) to service_role;
