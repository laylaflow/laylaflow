-- 20261209062059_auth_session_revocations.sql
-- Server-side denylist for Supabase access JWTs. Supabase signOut revokes
-- refresh sessions; this table also rejects already-issued access tokens.
create table if not exists public.auth_session_revocations (
  revocation_key text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  revoked_at timestamptz not null default now(),
  expires_at timestamptz not null,
  allowed_session_key text,
  constraint auth_session_revocations_key_length check (length(revocation_key) between 1 and 256)
);

create index if not exists auth_session_revocations_expires_at_idx
  on public.auth_session_revocations (expires_at);
create index if not exists auth_session_revocations_user_id_idx
  on public.auth_session_revocations (user_id);

alter table public.auth_session_revocations enable row level security;
revoke all on public.auth_session_revocations from public, anon, authenticated;
grant select, insert, update, delete on public.auth_session_revocations to service_role;
