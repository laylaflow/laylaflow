-- 0143_external_secret_stores.sql
-- External Secret Stores — bring-your-own-vault for credentials (Track 3).
--
-- Closes the n8n gap on enterprise governance: organizations that already
-- operate HashiCorp Vault, AWS Secrets Manager or Doppler as their central
-- secret store can keep doing so instead of duplicating every secret into
-- the LaylaFlow database. A LaylaFlow credential may now point at one of
-- these stores + a path inside it; at workflow execution time the engine
-- resolves the secret from the external store via the same safeFetch path
-- every other outbound HTTP call uses, and never persists the resolved
-- value beyond the worker lease.
--
-- What this migration buys:
--   1. external_secret_stores (org-scoped): a named, reusable binding to
--      an external secret store. The provider (hashicorp_vault |
--      aws_secrets_manager | doppler), the endpoint URL, and the encrypted
--      connection config (auth token / AWS role config / Doppler service
--      token) live here. The connection config is encrypted with the same
--      AES-GCM envelope as credential rows (src/services/credential-vault.ts).
--   2. credentials.external_store_id + external_secret_path: when both
--      are set on a credential row, the credential's `encrypted_data`
--      stays empty and the engine resolves the secret from the named
--      external store at runtime. The pair is foreign-key-bound to the
--      store, and the store cascades with the organization. RLS for the
--      new table mirrors the repository convention (is_org_member); the
--      existing credentials RLS already gates access by project_id.
--   3. credentials.external_field_map (jsonb, default '{}'): maps the
--      provider's secret payload fields to LaylaFlow credential field
--      names (e.g. {"apiKey": "token"} says the LaylaFlow `apiKey` should
--      come from the provider's `token` field). Defaults to the identity
--      map — a provider payload whose keys already match LaylaFlow's
--      convention works with no map.
--
-- Strictly additive: one new table + three nullable columns on the
-- existing credentials table + indexes + RLS + triggers. No existing
-- column, row or policy is touched.

create table if not exists external_secret_stores (
  id text primary key default ('ess-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 200),
  provider text not null check (provider in ('hashicorp_vault', 'aws_secrets_manager', 'doppler')),
  -- The endpoint URL the worker calls to resolve a secret. For
  -- hashicorp_vault this is the Vault server base URL (e.g. https://vault.example.com:8200);
  -- for aws_secrets_manager this is the regional service URL
  -- (e.g. https://secretsmanager.us-east-1.amazonaws.com) — empty means
  -- use the AWS SDK default endpoint resolution; for doppler this is the
  -- Doppler API base (https://api.doppler.com/v3).
  endpoint_url text not null default '' check (length(endpoint_url) <= 500),
  -- Encrypted connection config (AES-GCM envelope from credential-vault.ts).
  -- Schema depends on provider; see src/services/external-secret-stores.ts.
  encrypted_config text not null default '',
  -- Optional AWS region for aws_secrets_manager. Empty for the other
  -- providers. Stored plaintext because it is not secret; only the
  -- encrypted_config column holds secret material.
  aws_region text not null default '' check (length(aws_region) <= 80),
  status text not null default 'active' check (status in ('active', 'disabled', 'error')),
  last_tested_at timestamptz,
  last_error text not null default '' check (length(last_error) <= 2000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One name per org so an admin does not accidentally shadow a store with
-- another of the same name. The provider can repeat for the same name
-- only if the prior one was deleted (the unique index covers existing
-- rows only).
create unique index if not exists idx_ess_org_name
  on external_secret_stores (org_id, name);
create index if not exists idx_ess_org_status
  on external_secret_stores (org_id, status);

alter table external_secret_stores enable row level security;
create policy external_secret_stores_member on external_secret_stores
  for all
  using (is_org_member(org_id))
  with check (is_org_member(org_id));

drop trigger if exists external_secret_stores_set_updated_at on external_secret_stores;
create trigger external_secret_stores_set_updated_at
  before update on external_secret_stores
  for each row execute function public.set_updated_at();

-- Add the external-store reference columns to the existing credentials
-- table. All three are nullable: existing credentials stay self-contained
-- (encrypted_data holds the secret), and only credentials that opt in to
-- an external store set both external_store_id and external_secret_path.
alter table credentials
  add column if not exists external_store_id text references external_secret_stores(id) on delete set null,
  add column if not exists external_secret_path text not null default '' check (length(external_secret_path) <= 1000),
  add column if not exists external_field_map jsonb not null default '{}'::jsonb;

-- Index the external_store_id lookup so the engine can resolve a credential
-- via its store reference in O(log N).
create index if not exists idx_credentials_external_store
  on credentials (external_store_id)
  where external_store_id is not null;

-- When a credential is bound to an external store, the secret_path must
-- be non-empty. Encrypted_data is allowed to be empty in that mode (the
-- engine resolves from the store) but it is NOT required to be empty,
-- so a credential can carry a fallback/frozen snapshot while still being
-- resolvable from the store. The check uses a per-row partial expression
-- so an existing self-contained credential (external_store_id is null)
-- is unaffected.
alter table credentials
  add constraint credentials_external_path_required_when_bound
  check (
    external_store_id is null or
    length(btrim(external_secret_path)) between 1 and 1000
  );

-- Revoke the public/anon/authenticated roles on the new table. Only the
-- service role can read or write external secret stores; the API routes
-- run with the service role and enforce org membership via RLS.
revoke all on public.external_secret_stores from public, anon, authenticated;
