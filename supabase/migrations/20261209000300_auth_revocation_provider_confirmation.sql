-- 20261209000300_auth_revocation_provider_confirmation.sql
-- Keep non-current sessions blocked if Supabase's refresh-session revocation
-- has not yet been confirmed. This prevents a still-live refresh token from
-- minting a new access JWT that would bypass the timestamp cutoff.
alter table public.auth_session_revocations
  add column if not exists provider_revoked boolean not null default false;
