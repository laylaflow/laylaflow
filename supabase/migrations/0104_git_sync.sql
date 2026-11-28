-- Git Sync (environment promotion): one org-scoped connection describing a
-- GitHub repository that LaylaFlow workflow exports are pushed to and pulled
-- from. The connection references a credential row holding the GitHub token
-- (encrypted at rest through the credential vault like every other secret);
-- the service never stores or logs the token. Every push/pull is recorded as
-- an immutable audit run. Supabase/Postgres is the single source of truth;
-- the app reaches these tables only through the service-role client, so RLS
-- is enabled without policies like every other table in this schema.

create table if not exists git_sync_connections (
  id text primary key default ('gsc-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references organizations(id) on delete cascade,
  repo_owner text not null,
  repo_name text not null,
  branch text not null default 'main',
  directory text not null default 'laylaflow-workflows',
  credential_id text not null references credentials(id) on delete restrict,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id)
);

create table if not exists git_sync_runs (
  id text primary key default ('gsr-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references organizations(id) on delete cascade,
  connection_id text not null references git_sync_connections(id) on delete cascade,
  direction text not null check (direction in ('export', 'import')),
  status text not null check (status in ('success', 'failed')),
  workflow_count integer not null default 0,
  commit_sha text,
  error text,
  report jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table git_sync_connections enable row level security;
alter table git_sync_runs enable row level security;

create index if not exists idx_git_sync_connections_org on git_sync_connections(org_id);
create index if not exists idx_git_sync_runs_org on git_sync_runs(org_id);
create index if not exists idx_git_sync_runs_connection on git_sync_runs(connection_id, created_at desc);

-- Audit runs are append-only: no update or delete path exists in the app, and
-- the database rejects edits outright.
create or replace function public.prevent_git_sync_run_mutation()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'git sync runs are append-only';
end; $$;
create trigger git_sync_runs_append_only
  before update or delete on public.git_sync_runs
  for each row execute function public.prevent_git_sync_run_mutation();
-- Row triggers do not fire for TRUNCATE. Protect that operation separately.
create trigger git_sync_runs_no_truncate
  before truncate on public.git_sync_runs
  for each statement execute function public.prevent_git_sync_run_mutation();
revoke all on function public.prevent_git_sync_run_mutation() from public, anon, authenticated;
