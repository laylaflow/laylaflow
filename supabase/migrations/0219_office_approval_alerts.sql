-- 0219_office_approval_alerts.sql
-- Reminders and escalation for Virtual Office approvals. An office can name one backup approver and choose
-- how long an approval may wait before the owners and admins are reminded, and before it is escalated to the
-- backup. The alert table remembers what was already sent for each approval request so nobody is emailed twice.
-- Both tables are service-role only.

create table if not exists public.office_approval_settings (
  org_id text primary key references public.organizations(id) on delete cascade,
  backup_approver_id uuid,
  remind_after_minutes integer not null default 60 check (remind_after_minutes between 5 and 10080),
  escalate_after_minutes integer not null default 240 check (escalate_after_minutes between 10 and 10080),
  updated_by uuid,
  updated_at timestamptz not null default now(),
  check (escalate_after_minutes > remind_after_minutes)
);

create table if not exists public.office_approval_alerts (
  run_id text not null references public.virtual_office_runs(id) on delete cascade,
  requested_at timestamptz not null,
  org_id text not null references public.organizations(id) on delete cascade,
  reminder_sent_at timestamptz,
  escalated_at timestamptz,
  primary key (run_id, requested_at)
);

create index if not exists office_approval_alerts_org_idx on public.office_approval_alerts (org_id);

alter table public.office_approval_settings enable row level security;
alter table public.office_approval_alerts enable row level security;
revoke all on public.office_approval_settings from anon, authenticated;
revoke all on public.office_approval_alerts from anon, authenticated;
