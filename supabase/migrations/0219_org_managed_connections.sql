-- 0219_org_managed_connections.sql
-- Managed connections: an organization designates which apps are locked to
-- company-owned connections. Every row pins one app key (the same
-- credentials.integration_id the executors enforce) to one company connection
-- in this org. While a designation exists, workflow steps and agent tools that
-- use that app must run on the pinned connection: the runtime refuses any other
-- credential with MANAGED_CONNECTION_REQUIRED and the publish gate refuses a
-- definition that points elsewhere. Deleting the connection removes the
-- designation (cascade), so an app can never be locked to a missing credential.
-- Service-role only: reads and writes go through the server, which enforces
-- owner/admin on writes and org membership on reads.

create table if not exists public.org_managed_connections (
  id text primary key default ('omc-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  integration_key text not null check (integration_key ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  credential_id text not null references public.credentials(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (org_id, integration_key, credential_id)
);

create index if not exists org_managed_connections_org_idx
  on public.org_managed_connections (org_id);

create index if not exists org_managed_connections_credential_idx
  on public.org_managed_connections (credential_id);

alter table public.org_managed_connections enable row level security;
revoke all on public.org_managed_connections from anon, authenticated;

comment on table public.org_managed_connections is
  'Company-owned connection designations: while a row exists, the app may only run on the pinned org credential.';
