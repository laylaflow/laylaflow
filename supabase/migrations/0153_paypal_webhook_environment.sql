-- A PayPal app credential can be created in either the live or sandbox
-- developer dashboard. Keep the environment on the managed webhook endpoint,
-- because the same client/secret shape does not identify its API host.
alter table public.webhooks
  add column if not exists paypal_sandbox boolean not null default false;

comment on column public.webhooks.paypal_sandbox is
  'True when this managed webhook is registered and verified against the PayPal Sandbox API host.';
