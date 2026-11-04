-- Atomic membership activation for existing users.
-- The application uses the service-role client, but the database function
-- keeps the membership/profile transition transactional and rejects cross-org moves.

create or replace function public.activate_existing_organization_member(
  p_org_id text,
  p_user_id uuid,
  p_email text,
  p_role text
)
returns organization_members
language plpgsql
security definer
set search_path = public
as $$
declare
  profile_row profiles%rowtype;
  existing_member organization_members%rowtype;
  pending_member organization_members%rowtype;
  saved organization_members%rowtype;
begin
  if p_role not in ('owner','admin','member') then
    raise exception 'invalid member role';
  end if;

  select * into profile_row
  from profiles
  where id = p_user_id
  for update;

  if not found then
    raise exception 'profile not found';
  end if;

  if profile_row.org_id is not null and profile_row.org_id <> p_org_id then
    raise exception 'User already belongs to another organization';
  end if;

  select * into existing_member
  from organization_members
  where org_id = p_org_id
    and user_id = p_user_id
  for update;

  if found then
    if existing_member.status = 'active' then
      raise exception 'User is already an active member of this organization';
    end if;

    update organization_members
    set email = lower(trim(coalesce(p_email, existing_member.email))),
        role = p_role,
        status = 'active',
        updated_at = now()
    where id = existing_member.id
    returning * into saved;
  else
    select * into pending_member
    from organization_members
    where org_id = p_org_id
      and user_id is null
      and status = 'invited'
      and lower(email) = lower(trim(p_email))
    for update;

    if found then
      update organization_members
      set user_id = p_user_id,
          email = lower(trim(coalesce(p_email, pending_member.email))),
          role = p_role,
          status = 'active',
          updated_at = now()
      where id = pending_member.id
      returning * into saved;
    else
      insert into organization_members(org_id, user_id, email, role, status)
      values (p_org_id, p_user_id, lower(trim(p_email)), p_role, 'active')
      returning * into saved;
    end if;
  end if;

  update profiles
  set org_id = p_org_id,
      role = p_role,
      updated_at = now()
  where id = p_user_id;

  return saved;
end;
$$;

revoke all on function public.activate_existing_organization_member(text, uuid, text, text) from public;
revoke all on function public.activate_existing_organization_member(text, uuid, text, text) from anon;
revoke all on function public.activate_existing_organization_member(text, uuid, text, text) from authenticated;
grant execute on function public.activate_existing_organization_member(text, uuid, text, text) to service_role;
