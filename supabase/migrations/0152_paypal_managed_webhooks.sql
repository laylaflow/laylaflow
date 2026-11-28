-- PayPal webhook verification requires the provider-issued webhook ID and
-- the project-scoped app credential that owns it. Credentials remain encrypted
-- in public.credentials; only their foreign key and the public webhook ID live here.
alter table public.webhooks
  add column if not exists paypal_webhook_id text,
  add column if not exists paypal_credential_id text references public.credentials(id) on delete set null;

create unique index if not exists idx_webhooks_paypal_webhook_id
  on public.webhooks(paypal_webhook_id)
  where paypal_webhook_id is not null;

comment on column public.webhooks.paypal_webhook_id is
  'PayPal-issued webhook ID required by PayPal verify-webhook-signature; not a secret.';
comment on column public.webhooks.paypal_credential_id is
  'Project-scoped encrypted PayPal REST app credential used to obtain OAuth tokens for webhook verification.';
