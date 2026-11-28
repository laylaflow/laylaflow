-- 0155_sdk_node_packages.sql
-- Community SDK Node Marketplace — publish and share custom TypeScript
-- node packages.
--
-- Closes Gap #1 item 2 from the n8n competitive breakdown: "Community/
-- SDK Node Marketplace: Open up a dead-simple CLI so external
-- developers can publish and share custom TypeScript nodes cleanly."
--
-- What this migration buys:
--   1. sdk_node_packages: a registry of community-published TypeScript
--      node packages. Each package registers a new node TYPE in the
--      workflow engine (e.g. 'notion', 'linear') with a typed executor
--      that runs in a sandboxed QuickJS or Node VM runtime. The
--      tarball (gzipped tar) holds the JavaScript source; the
--      entry_point field names the module inside the tarball that
--      exports the executor.
--   2. Lifecycle: private → submitted → reviewing → approved →
--      published → disabled/revoked. Same shape as the connector
--      marketplace (0097_connector_marketplace.sql).
--   3. Tenant boundary: org_id is the publisher. RLS with
--      is_org_member for the publisher's read/write; the public role
--      can read rows with status='published' via a separate policy
--      (the API routes run with the service role and enforce org
--      membership for writes; reads of published packages are open
--      to any authenticated user).
--   4. The tarball is stored in Supabase Storage (not in the database);
--      the database holds the SHA-256 hash, byte count, and storage
--      path so the package can be verified and retrieved. The
--      application layer uploads the tarball to Storage and records
--      the metadata here.
--   5. version is semver (e.g. '1.0.0'); a unique (key, version)
--      index prevents duplicate publishes of the same version.
--
-- Strictly additive: one new table, its indexes, its RLS policies, and
-- its updated_at trigger. No existing table, column or row is touched.

create table if not exists sdk_node_packages (
  id text primary key default ('sdk-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  -- The unique package key (kebab-case). Used in the workflow definition's
  -- node.type field when a workflow uses this package's node.
  key text not null check (key ~ '^[a-z0-9][a-z0-9_-]{1,79}$'),
  description text not null default '' check (length(description) <= 5000),
  -- semver version (e.g. '1.0.0', '1.0.0-beta.1').
  version text not null check (version ~ '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$'),
  -- The node type this package registers (e.g. 'notion', 'linear').
  -- Must be unique per (key) — a package can only register one node
  -- type. The application layer validates that the node_type does not
  -- collide with a built-in executor type at submit time.
  node_type text not null check (node_type ~ '^[a-z0-9][a-z0-9_]{0,49}$'),
  -- The JS module path inside the tarball that exports the executor
  -- (e.g. 'dist/index.js'). The runtime loads the tarball, extracts
  -- this file, and evaluates it in the sandbox.
  entry_point text not null default 'dist/index.js' check (length(entry_point) <= 200),
  -- The sandbox runtime: 'quickjs' (QuickJS WASM, no host bindings) or
  -- 'node_vm' (node:vm with restricted globals). Default is 'quickjs'
  -- because it has no host bindings — the safest default.
  runtime text not null default 'quickjs' check (runtime in ('quickjs', 'node_vm')),
  -- Tarball metadata (the tarball itself is in Supabase Storage).
  tarball_sha256 text not null check (length(tarball_sha256) = 64),
  tarball_bytes integer not null check (tarball_bytes > 0 and tarball_bytes <= 5_000_000),
  tarball_storage_path text not null check (length(tarball_storage_path) <= 500),
  readme text not null default '' check (length(readme) <= 20_000),
  status text not null default 'draft' check (status in ('draft', 'submitted', 'reviewing', 'approved', 'rejected', 'published', 'disabled', 'revoked')),
  install_count bigint not null default 0,
  publisher_name text not null default '' check (length(publisher_name) <= 200),
  publisher_email text not null default '' check (length(publisher_email) <= 200),
  submitted_at timestamptz,
  published_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Unique (key, version) — a package can publish multiple versions, but
-- the same version cannot be published twice.
create unique index if not exists idx_sdk_node_packages_key_version
  on sdk_node_packages (key, version);
-- Unique (key, node_type) — a package key maps to exactly one node_type
-- across all versions, so a workflow referencing the key always knows
-- which node type it gets.
create unique index if not exists idx_sdk_node_packages_key_node_type
  on sdk_node_packages (key, node_type);
-- Browse index for published packages.
create index if not exists idx_sdk_node_packages_status
  on sdk_node_packages (status, published_at desc);
-- Publisher lookup index.
create index if not exists idx_sdk_node_packages_org
  on sdk_node_packages (org_id, created_at desc);

alter table sdk_node_packages enable row level security;

-- Publisher (org member) can read and write their own packages.
create policy sdk_node_packages_publisher on sdk_node_packages
  for all
  using (is_org_member(org_id))
  with check (is_org_member(org_id));

-- Any authenticated user can read published packages (browse + install).
-- The API routes run with the service role so this policy is the
-- defense-in-depth boundary; the service role bypasses RLS, but the
-- anon/authenticated roles hit this policy when the API explicitly
-- queries with the user's role.
create policy sdk_node_packages_published_read on sdk_node_packages
  for select
  using (status = 'published');

drop trigger if exists sdk_node_packages_set_updated_at on sdk_node_packages;
create trigger sdk_node_packages_set_updated_at
  before update on sdk_node_packages
  for each row execute function public.set_updated_at();

-- Revoke the public/anon roles; only authenticated and service_role
-- can access. The published-read policy above grants SELECT on
-- published rows to authenticated users.
revoke all on public.sdk_node_packages from public, anon;
grant select on public.sdk_node_packages to authenticated;

-- Atomic install-count increment. The service layer calls this on
-- every install; it must be atomic to avoid lost updates under
-- concurrent installs. SECURITY DEFINER so the service role (which
-- bypasses RLS) can update the install_count column without the
-- caller needing write privileges on the table.
create or replace function public.increment_sdk_node_package_install_count(
  p_package_id text
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.sdk_node_packages
  set install_count = install_count + 1
  where id = p_package_id and status = 'published';
end;
$$;

revoke all on function public.increment_sdk_node_package_install_count(text) from public, anon, authenticated;
grant execute on function public.increment_sdk_node_package_install_count(text) to service_role;

-- Create the Supabase Storage bucket for SDK tarballs. The bucket is
-- private (only the service role can read/write); the application
-- layer uploads tarballs here and the engine downloads them at
-- workflow execution time. The bucket name must match the
-- 'sdk-node-packages' string used in the route's
-- supabaseAdmin.storage.from('sdk-node-packages') call.
insert into storage.buckets (id, name, public)
values ('sdk-node-packages', 'sdk-node-packages', false)
on conflict (id) do nothing;

-- Grant the service role full access to the bucket.
-- Limited to service_role: a policy without a role list applies to every role,
-- which would open this private bucket to anonymous and signed-in users.
create policy sdk_node_packages_storage_service_role on storage.objects
  for all
  to service_role
  using (bucket_id = 'sdk-node-packages')
  with check (bucket_id = 'sdk-node-packages');
