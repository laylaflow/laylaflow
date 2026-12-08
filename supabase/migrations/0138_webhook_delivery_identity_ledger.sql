-- 0133: preserve authenticated delivery identity separately from provider transport IDs.
-- GitHub/Shopify delivery headers are useful diagnostics but are not covered by
-- their body HMAC. They must never become the replay/idempotency authority.
alter table public.webhook_deliveries
  add column if not exists delivery_identity_hash text,
  add column if not exists provider_delivery_id text,
  add column if not exists provider_delivery_id_trust text not null default 'untrusted';

alter table public.webhook_deliveries
  drop constraint if exists webhook_deliveries_identity_hash_format,
  add constraint webhook_deliveries_identity_hash_format
    check (delivery_identity_hash is null or delivery_identity_hash ~ '^[a-f0-9]{64}$'),
  drop constraint if exists webhook_deliveries_provider_delivery_id_length,
  add constraint webhook_deliveries_provider_delivery_id_length
    check (provider_delivery_id is null or length(provider_delivery_id) between 1 and 200),
  drop constraint if exists webhook_deliveries_provider_delivery_id_trust_check,
  add constraint webhook_deliveries_provider_delivery_id_trust_check
    check (provider_delivery_id_trust in ('untrusted'));

create index if not exists idx_webhook_deliveries_identity_hash
  on public.webhook_deliveries(webhook_id, delivery_identity_hash)
  where delivery_identity_hash is not null;

-- Keep provider payload/identity metadata server-only. The table already has
-- RLS enabled and client grants revoked; reaffirm the boundary for new columns.
alter table public.webhook_deliveries enable row level security;
revoke all on public.webhook_deliveries from public, anon, authenticated;
