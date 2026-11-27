-- Token health metadata and safe credential-specific OAuth reconnection.
alter table public.credentials
  add column if not exists token_expires_at timestamptz,
  add column if not exists expiry_alert_sent_7d boolean not null default false,
  add column if not exists expiry_alert_sent_24h boolean not null default false,
  add column if not exists last_token_refresh_at timestamptz,
  add column if not exists token_refresh_error text;

create index if not exists idx_credentials_token_expires_at
  on public.credentials (token_expires_at)
  where token_expires_at is not null and auth_type = 'oauth2';

alter table public.oauth_states
  add column if not exists reconnect_credential_id text
  references public.credentials(id) on delete set null;
