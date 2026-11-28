-- Removing someone from an organization now also erases their private agent notes
-- in that organization (Phase 3.4 retention). Before this, the notes stayed in the
-- table forever: nobody else could read them, but the text was still stored, and it
-- would have reappeared if the person was ever added back.
--
-- Same function, same checks and same transaction as 0013. The only addition is the
-- erase step, so a removal either removes the member AND erases their notes, or neither.
-- Only notes with scope 'user' for that person in THIS organization are touched: notes the
-- person wrote for the organization or a project belong to the organization and stay.
-- Their text is erased the same way as a deletion (tombstone keeps id, scope and who/when).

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

  update agent_memories
  set content = null, status = 'deleted', deleted_at = now(), deleted_by = p_actor_user_id
  where org_id = p_org_id and scope_kind = 'user' and user_id = p_user_id and status <> 'deleted';

  return true;
end;
$$;

revoke all on function public.remove_organization_member(text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.remove_organization_member(text, uuid, uuid) to service_role;
