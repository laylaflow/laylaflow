-- Stripe-managed webhook endpoint lifecycle.
-- The API credential remains in the existing encrypted credentials vault.
alter table public.webhooks
  add column if not exists stripe_endpoint_id text,
  add column if not exists stripe_credential_id text references public.credentials(id) on delete set null;

create unique index if not exists idx_webhooks_stripe_endpoint_id
  on public.webhooks(stripe_endpoint_id)
  where stripe_endpoint_id is not null;

create index if not exists idx_webhooks_stripe_credential_id
  on public.webhooks(stripe_credential_id)
  where stripe_credential_id is not null;

comment on column public.webhooks.stripe_endpoint_id is
  'Remote Stripe webhook endpoint ID. NULL for non-Stripe webhook providers.';
comment on column public.webhooks.stripe_credential_id is
  'Project-scoped encrypted Stripe API credential used to manage the remote endpoint.';
