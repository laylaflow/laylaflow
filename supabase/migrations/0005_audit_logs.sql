create table if not exists audit_logs (
  id text primary key default ('audit-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text references organizations(id) on delete set null,
  user_id uuid references auth.users(id) on delete set null,
  action text not null,
  resource_type text not null,
  resource_id text,
  metadata jsonb not null default '{}'::jsonb,
  ip_address inet,
  user_agent text,
  created_at timestamptz not null default now()
);

create index if not exists idx_audit_logs_org_created on audit_logs(org_id, created_at desc);
create index if not exists idx_audit_logs_resource on audit_logs(resource_type, resource_id, created_at desc);
create index if not exists idx_audit_logs_user_created on audit_logs(user_id, created_at desc);

alter table audit_logs enable row level security;
create policy audit_logs_member_read on audit_logs for select using (is_org_member(org_id));
revoke all on audit_logs from anon;
grant select on audit_logs to authenticated;
