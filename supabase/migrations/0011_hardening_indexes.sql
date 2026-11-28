-- Additional integrity/index hardening.
with duplicates as (
  select id,
         row_number() over (partition by org_id, lower(email) order by created_at desc, id desc) as rn
  from organization_members
  where user_id is null and status = 'invited'
)
delete from organization_members m
using duplicates d
where m.id = d.id and d.rn > 1;

create unique index if not exists idx_org_members_pending_invite_email
  on organization_members (org_id, lower(email))
  where user_id is null and status = 'invited';

create index if not exists idx_org_members_user_org_status
  on organization_members (user_id, org_id, status);

create index if not exists idx_oauth_states_user_expiry
  on oauth_states (user_id, expires_at);
