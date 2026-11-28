-- Invitation-aware auth bootstrap and atomic membership state transitions.
-- A new invited user may join only when an existing invitation row matches
-- the user's email and invited organization. Otherwise the normal bootstrap
-- creates a brand-new organization.

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  org_id text;
  org_name text;
  slug_base text;
  slug_value text;
  invited_org_id text;
  invited_role text;
  invited_member_id text;
begin
  invited_org_id := nullif(trim(new.raw_user_meta_data->>'invited_org_id'), '');
  invited_role := case
    when new.raw_user_meta_data->>'invited_role' in ('owner','admin','member')
      then new.raw_user_meta_data->>'invited_role'
    else 'member'
  end;

  if invited_org_id is not null then
    select om.id, om.org_id
      into invited_member_id, org_id
    from organization_members om
    where om.org_id = invited_org_id
      and om.user_id is null
      and om.status = 'invited'
      and lower(om.email) = lower(coalesce(new.email, ''))
    for update;

    if invited_member_id is not null then
      -- The invitation row is authoritative. Never trust role/org metadata
      -- supplied by the end user during signup; raw_user_meta_data is user-
      -- writable and must not be a privilege source.
      select om.role into invited_role
      from organization_members om
      where om.id = invited_member_id
      for update;

      update organization_members
      set user_id = new.id,
          status = 'active',
          role = coalesce(invited_role, 'member'),
          email = coalesce(new.email, email),
          updated_at = now()
      where id = invited_member_id;

      insert into profiles(id, email, display_name, org_id, role)
      values (
        new.id,
        coalesce(new.email, ''),
        coalesce(new.raw_user_meta_data->>'name', ''),
        org_id,
        coalesce(invited_role, 'member')
      )
      on conflict (id) do update
      set email = excluded.email,
          display_name = excluded.display_name,
          org_id = excluded.org_id,
          role = excluded.role,
          updated_at = now();

      return new;
    end if;
  end if;

  org_name := coalesce(nullif(trim(new.raw_user_meta_data->>'org_name'), ''), 'My Organization');
  slug_base := left(regexp_replace(lower(org_name), '[^a-z0-9]+', '-', 'g'), 48);
  slug_base := trim(both '-' from slug_base);
  if slug_base = '' then slug_base := 'organization'; end if;
  slug_value := slug_base || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  org_id := 'org-' || replace(gen_random_uuid()::text, '-', '');

  insert into organizations(id, name, slug)
  values (org_id, org_name, slug_value);

  insert into profiles(id, email, display_name, org_id, role)
  values (new.id, coalesce(new.email, ''), coalesce(new.raw_user_meta_data->>'name', ''), org_id, 'owner');

  insert into organization_members(org_id, user_id, email, role, status)
  values (org_id, new.id, coalesce(new.email, ''), 'owner', 'active');

  return new;
end;
$$;

revoke all on function public.handle_new_user() from public;
revoke all on function public.handle_new_user() from anon;
revoke all on function public.handle_new_user() from authenticated;

create or replace function public.update_organization_member_role(
  p_org_id text,
  p_user_id uuid,
  p_role text
)
returns organization_members
language plpgsql
security definer
set search_path = public
as $$
declare
  target organization_members%rowtype;
  saved organization_members%rowtype;
begin
  if p_role not in ('owner','admin','member') then
    raise exception 'invalid member role';
  end if;

  select * into target
  from organization_members
  where org_id = p_org_id and user_id = p_user_id and status = 'active'
  for update;

  if not found then raise exception 'member not found'; end if;

  if target.role = 'owner' and p_role <> 'owner' then
    if (select count(*) from organization_members
        where org_id = p_org_id and role = 'owner' and status = 'active') <= 1 then
      raise exception 'organization must retain at least one active owner';
    end if;
  end if;

  update organization_members
  set role = p_role, updated_at = now()
  where id = target.id
  returning * into saved;

  update profiles
  set role = p_role, updated_at = now()
  where id = p_user_id and org_id = p_org_id;

  return saved;
end;
$$;

create or replace function public.remove_organization_member(
  p_org_id text,
  p_user_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  target organization_members%rowtype;
begin
  select * into target
  from organization_members
  where org_id = p_org_id and user_id = p_user_id
  for update;

  if not found then raise exception 'member not found'; end if;

  if target.role = 'owner' and target.status = 'active' then
    if (select count(*) from organization_members
        where org_id = p_org_id and role = 'owner' and status = 'active') <= 1 then
      raise exception 'organization must retain at least one active owner';
    end if;
  end if;

  delete from organization_members where id = target.id;
  update profiles
  set org_id = null, role = 'member', updated_at = now()
  where id = p_user_id and org_id = p_org_id;

  return true;
end;
$$;

revoke all on function public.update_organization_member_role(text, uuid, text) from public;
revoke all on function public.update_organization_member_role(text, uuid, text) from anon;
revoke all on function public.update_organization_member_role(text, uuid, text) from authenticated;
grant execute on function public.update_organization_member_role(text, uuid, text) to service_role;

revoke all on function public.remove_organization_member(text, uuid) from public;
revoke all on function public.remove_organization_member(text, uuid) from anon;
revoke all on function public.remove_organization_member(text, uuid) from authenticated;
grant execute on function public.remove_organization_member(text, uuid) to service_role;
