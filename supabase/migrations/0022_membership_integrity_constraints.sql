-- v11 membership integrity hardening.
-- These constraints make invitation/member invariants atomic at the database boundary.

create unique index if not exists idx_org_members_org_lower_email
  on public.organization_members(org_id, lower(email));

create unique index if not exists idx_org_members_one_active_user
  on public.organization_members(user_id)
  where user_id is not null and status = 'active';

create unique index if not exists idx_profiles_lower_email
  on public.profiles(lower(email))
  where email <> '';

-- An invited row is intentionally user-less; active/suspended membership rows
-- must always identify a real auth user.
alter table public.organization_members
  drop constraint if exists organization_members_status_user_consistency;

alter table public.organization_members
  add constraint organization_members_status_user_consistency
  check (
    (status = 'invited' and user_id is null)
    or
    (status in ('active', 'suspended') and user_id is not null)
  );
