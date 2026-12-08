-- Shopify-managed webhook subscriptions.
-- Access tokens remain in the encrypted project credentials vault; app secrets
-- continue to use webhooks.secret_encrypted for Shopify HMAC verification.
alter table public.webhooks
  add column if not exists shopify_subscription_ids text,
  add column if not exists shopify_credential_id text references public.credentials(id) on delete set null;

create unique index if not exists idx_webhooks_shopify_subscription_ids
  on public.webhooks(shopify_subscription_ids)
  where shopify_subscription_ids is not null;

create index if not exists idx_webhooks_shopify_credential_id
  on public.webhooks(shopify_credential_id)
  where shopify_credential_id is not null;

comment on column public.webhooks.shopify_subscription_ids is
  'Comma-separated Shopify Admin GraphQL WebhookSubscription GIDs created for this LaylaFlow endpoint, one per selected topic.';
comment on column public.webhooks.shopify_credential_id is
  'Project-scoped encrypted Shopify Admin API credential used to manage remote subscriptions.';
