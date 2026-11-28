-- 0161_mcp_oauth_server.sql
-- LaylaFlow as a sign-in provider for AI assistants (Claude, ChatGPT and others).
-- An assistant registers itself as a public client, a signed-in owner or admin approves it on a
-- consent page, and the assistant exchanges a one-time code (with PKCE) for a short-lived
-- service API token plus a rotating refresh token. The access token is an ordinary row in
-- api_tokens, so the MCP endpoint and its scope checks are unchanged.
--
-- Strictly additive: three new tables, locked down to the service role. Secrets are stored as
-- SHA-256 digests only.

create table if not exists public.mcp_oauth_clients (
  id text primary key,
  client_name text not null check (char_length(client_name) between 1 and 100),
  redirect_uris text[] not null check (cardinality(redirect_uris) between 1 and 5),
  created_at timestamptz not null default now()
);

create table if not exists public.mcp_oauth_codes (
  code_hash text primary key check (code_hash ~ '^[a-f0-9]{64}$'),
  client_id text not null references public.mcp_oauth_clients(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id text not null references public.organizations(id) on delete cascade,
  scopes text[] not null check (cardinality(scopes) between 1 and 20),
  redirect_uri text not null check (char_length(redirect_uri) <= 2000),
  code_challenge text not null check (code_challenge ~ '^[A-Za-z0-9_-]{43,128}$'),
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists mcp_oauth_codes_expiry_idx on public.mcp_oauth_codes (expires_at);

create table if not exists public.mcp_oauth_refresh_tokens (
  token_hash text primary key check (token_hash ~ '^[a-f0-9]{64}$'),
  family_id uuid not null,
  client_id text not null references public.mcp_oauth_clients(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id text not null references public.organizations(id) on delete cascade,
  scopes text[] not null check (cardinality(scopes) between 1 and 20),
  api_token_id uuid references public.api_tokens(id) on delete set null,
  expires_at timestamptz not null,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists mcp_oauth_refresh_family_idx on public.mcp_oauth_refresh_tokens (family_id);
create index if not exists mcp_oauth_refresh_user_idx on public.mcp_oauth_refresh_tokens (user_id, org_id);

alter table public.mcp_oauth_clients enable row level security;
alter table public.mcp_oauth_codes enable row level security;
alter table public.mcp_oauth_refresh_tokens enable row level security;
revoke all on table public.mcp_oauth_clients from public, anon, authenticated;
revoke all on table public.mcp_oauth_codes from public, anon, authenticated;
revoke all on table public.mcp_oauth_refresh_tokens from public, anon, authenticated;
grant select, insert, update, delete on table public.mcp_oauth_clients to service_role;
grant select, insert, update, delete on table public.mcp_oauth_codes to service_role;
grant select, insert, update, delete on table public.mcp_oauth_refresh_tokens to service_role;

comment on table public.mcp_oauth_clients is 'Assistant apps that registered themselves to sign in to LaylaFlow (public clients, PKCE only).';
comment on table public.mcp_oauth_codes is 'One-time authorization codes, stored as SHA-256 digests. Valid for minutes.';
comment on table public.mcp_oauth_refresh_tokens is 'Rotating refresh tokens, stored as SHA-256 digests. Reuse of a used token revokes its whole family.';
