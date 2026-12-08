-- Indexes required by the live authorization path and existing-user invitations.
create index if not exists idx_org_members_user_org_status
  on organization_members(user_id, org_id, status);

create index if not exists idx_profiles_email
  on profiles(email);
