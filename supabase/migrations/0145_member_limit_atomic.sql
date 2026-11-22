-- Atomic member cap for invitations.
--
-- The plan's member limit used to be checked in the API before the invitation function ran, so two invitations
-- sent at the same moment could both pass the check and together exceed the cap. These two wrappers take one
-- lock per organization, count the seats inside the same transaction, and only then call the existing
-- invitation functions, which stay exactly as they are.
--
-- A seat is a person who has joined or has a pending invitation. Suspended members do not take a seat. A
-- request that adds no seat (re-inviting a pending address, binding a pending invitation to its account)
-- is never refused. p_max_members null means no cap. The API passes the cap of the organization's plan.

create or replace function public.create_organization_invitation_within_limit(
  p_org_id text,
  p_actor_user_id uuid,
  p_email text,
  p_role text,
  p_max_members integer
)
returns organization_members
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_email text := lower(trim(p_email));
  seats integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('org_member_seats:' || p_org_id, 0));

  if p_max_members is not null
     and not exists (
       select 1 from organization_members
       where org_id = p_org_id and lower(email) = normalized_email and status = 'invited'
     ) then
    select count(*) into seats from organization_members
    where org_id = p_org_id and status in ('active', 'invited');
    if seats >= p_max_members then raise exception 'Member limit reached'; end if;
  end if;

  return public.create_organization_invitation(p_org_id, p_actor_user_id, p_email, p_role);
end;
$$;

create or replace function public.activate_existing_organization_member_within_limit(
  p_org_id text,
  p_user_id uuid,
  p_email text,
  p_role text,
  p_actor_user_id uuid,
  p_max_members integer
)
returns organization_members
language plpgsql
security definer
set search_path = public
as $$
declare
  seats integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('org_member_seats:' || p_org_id, 0));

  -- A pending invitation for this address already holds a seat, and an active member holds one too (the
  -- activation function reports that case itself). Anything else takes a new seat.
  if p_max_members is not null
     and not exists (
       select 1 from organization_members
       where org_id = p_org_id and user_id is null and status = 'invited'
         and lower(email) = lower(trim(p_email))
     )
     and not exists (
       select 1 from organization_members
       where org_id = p_org_id and user_id = p_user_id and status = 'active'
     ) then
    select count(*) into seats from organization_members
    where org_id = p_org_id and status in ('active', 'invited');
    if seats >= p_max_members then raise exception 'Member limit reached'; end if;
  end if;

  return public.activate_existing_organization_member(p_org_id, p_user_id, p_email, p_role, p_actor_user_id);
end;
$$;

revoke all on function public.create_organization_invitation_within_limit(text, uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.create_organization_invitation_within_limit(text, uuid, text, text, integer) to service_role;
revoke all on function public.activate_existing_organization_member_within_limit(text, uuid, text, text, uuid, integer) from public, anon, authenticated;
grant execute on function public.activate_existing_organization_member_within_limit(text, uuid, text, text, uuid, integer) to service_role;
