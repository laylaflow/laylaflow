-- Invitation authorization hardening.
-- Owner-role invitations are a privileged organization change and must be
-- attributable to an active organization owner. The database enforces this
-- for both existing users and new-user auth bootstrap.
alter table if exists public.organization_members
  add column if not exists invited_by uuid references auth.users(id) on delete set null;

create index if not exists idx_org_members_invited_by
  on public.organization_members(invited_by)
  where invited_by is not null;

drop function if exists public.activate_existing_organization_member(text, uuid, text, text);
create or replace function public.activate_existing_organization_member(
  p_org_id text,
  p_user_id uuid,
  p_email text,
  p_role text,
  p_actor_user_id uuid
)
returns organization_members
language plpgsql
security definer
set search_path = public
as $$
declare
  actor_role text;
  profile_row profiles%rowtype;
  existing_member organization_members%rowtype;
  pending_member organization_members%rowtype;
  saved organization_members%rowtype;
begin
  if p_role not in ('owner','admin','member') then raise exception 'invalid member role'; end if;

  select role into actor_role
  from organization_members
  where org_id = p_org_id and user_id = p_actor_user_id and status = 'active'
  for update;
  if actor_role is null then raise exception 'actor is not an active organization member'; end if;
  if actor_role not in ('owner','admin') then raise exception 'actor is not authorized'; end if;
  if p_role = 'owner' and actor_role <> 'owner' then raise exception 'only owner may grant owner role'; end if;

  select * into profile_row from profiles where id = p_user_id for update;
  if not found then raise exception 'profile not found'; end if;
  if profile_row.org_id is not null and profile_row.org_id <> p_org_id then raise exception 'User already belongs to another organization'; end if;

  select * into existing_member
  from organization_members
  where org_id = p_org_id and user_id = p_user_id
  for update;
  if found then
    if existing_member.status = 'active' then raise exception 'User is already an active member of this organization'; end if;
    update organization_members
      set email = lower(trim(coalesce(p_email, existing_member.email))),
          role = p_role,
          status = 'active',
          invited_by = coalesce(existing_member.invited_by, p_actor_user_id),
          updated_at = now()
    where id = existing_member.id
    returning * into saved;
  else
    select * into pending_member
    from organization_members
    where org_id = p_org_id and user_id is null and status = 'invited'
      and lower(email) = lower(trim(p_email))
    for update;
    if found then
      update organization_members
        set user_id = p_user_id,
            email = lower(trim(coalesce(p_email, pending_member.email))),
            role = p_role,
            status = 'active',
            invited_by = coalesce(pending_member.invited_by, p_actor_user_id),
            updated_at = now()
      where id = pending_member.id
      returning * into saved;
    else
      insert into organization_members(org_id, user_id, email, role, status, invited_by)
      values (p_org_id, p_user_id, lower(trim(p_email)), p_role, 'active', p_actor_user_id)
      returning * into saved;
    end if;
  end if;

  update profiles set org_id = p_org_id, role = p_role, updated_at = now() where id = p_user_id;
  return saved;
end;
$$;

create or replace function public.create_organization_invitation(
  p_org_id text,
  p_actor_user_id uuid,
  p_email text,
  p_role text
)
returns organization_members
language plpgsql
security definer
set search_path = public
as $$
declare
  actor_role text;
  normalized_email text;
  saved organization_members%rowtype;
begin
  normalized_email := lower(trim(p_email));
  if normalized_email = '' or length(normalized_email) > 320 then raise exception 'invalid invitation email'; end if;
  if p_role not in ('owner','admin','member') then raise exception 'invalid member role'; end if;

  select role into actor_role
  from organization_members
  where org_id = p_org_id and user_id = p_actor_user_id and status = 'active'
  for update;
  if actor_role is null then raise exception 'actor is not an active organization member'; end if;
  if actor_role not in ('owner','admin') then raise exception 'actor is not authorized'; end if;
  if p_role = 'owner' and actor_role <> 'owner' then raise exception 'only owner may grant owner role'; end if;

  if exists (
    select 1 from organization_members
    where org_id = p_org_id and lower(email) = normalized_email and status = 'active'
  ) then
    raise exception 'An active member already exists for this email';
  end if;

  -- A prior delivery failure must be retryable without creating a second
  -- membership row. Preserve the original invitation identity while moving the
  -- request under the latest authorized actor and role.
  select * into saved
  from organization_members
  where org_id = p_org_id and lower(email) = normalized_email and status = 'invited'
  for update;
  if found then
    update organization_members
    set role = p_role,
        invited_by = p_actor_user_id,
        updated_at = now()
    where id = saved.id
    returning * into saved;
    return saved;
  end if;

  insert into organization_members(org_id, user_id, email, role, status, invited_by)
  values (p_org_id, null, normalized_email, p_role, 'invited', p_actor_user_id)
  returning * into saved;

  return saved;
end;
$$;

-- Re-assert the invitation bootstrap with database-authoritative inviter role.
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
  invited_by_user uuid;
  inviter_role text;
begin
  invited_org_id := nullif(trim(new.raw_user_meta_data->>'invited_org_id'), '');

  if invited_org_id is not null then
    select om.id, om.org_id, om.role, om.invited_by
      into invited_member_id, org_id, invited_role, invited_by_user
    from organization_members om
    where om.org_id = invited_org_id
      and om.user_id is null
      and om.status = 'invited'
      and lower(om.email) = lower(coalesce(new.email, ''))
    for update;

    if invited_member_id is not null then
      if invited_role = 'owner' then
        select om.role into inviter_role
        from organization_members om
        where om.org_id = org_id and om.user_id = invited_by_user and om.status = 'active'
        for update;
        if inviter_role <> 'owner' then
          raise exception 'owner invitations must be created by an active organization owner';
        end if;
      end if;

      update organization_members
      set user_id = new.id, status = 'active', email = coalesce(new.email, email), updated_at = now()
      where id = invited_member_id;

      insert into profiles(id, email, display_name, org_id, role)
      values (new.id, coalesce(new.email, ''), coalesce(new.raw_user_meta_data->>'name', ''), org_id, coalesce(invited_role, 'member'))
      on conflict (id) do update
      set email = excluded.email, display_name = excluded.display_name,
          org_id = excluded.org_id, role = excluded.role, updated_at = now();
      return new;
    end if;

    -- A signup carrying an invitation organization marker must correspond to
    -- a real, pending invitation. Never silently downgrade a bad/malformed
    -- invitation into an unrelated new organization.
    raise exception 'invalid or expired organization invitation';
  end if;

  org_name := coalesce(nullif(trim(new.raw_user_meta_data->>'org_name'), ''), 'My Organization');
  slug_base := left(regexp_replace(lower(org_name), '[^a-z0-9]+', '-', 'g'), 48);
  slug_base := trim(both '-' from slug_base);
  if slug_base = '' then slug_base := 'organization'; end if;
  slug_value := slug_base || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  org_id := 'org-' || replace(gen_random_uuid()::text, '-', '');

  insert into organizations(id, name, slug) values (org_id, org_name, slug_value);
  insert into profiles(id, email, display_name, org_id, role)
  values (new.id, coalesce(new.email, ''), coalesce(new.raw_user_meta_data->>'name', ''), org_id, 'owner');
  insert into organization_members(org_id, user_id, email, role, status)
  values (org_id, new.id, coalesce(new.email, ''), 'owner', 'active');
  return new;
end;
$$;

revoke all on function public.activate_existing_organization_member(text, uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.activate_existing_organization_member(text, uuid, text, text, uuid) to service_role;
revoke all on function public.create_organization_invitation(text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.create_organization_invitation(text, uuid, text, text) to service_role;
revoke all on function public.handle_new_user() from public, anon, authenticated;
