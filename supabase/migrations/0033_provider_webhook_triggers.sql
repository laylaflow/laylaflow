-- Provider-aware inbound webhook triggers. Existing endpoints retain their
-- FlowPilot HMAC contract; Stripe endpoints use Stripe's timestamped v1 scheme.
alter table public.webhooks
  add column if not exists signature_type text not null default 'hmac_sha256',
  add column if not exists event_types text[] not null default '{}'::text[];

update public.webhooks
set signature_type = case when integration_id = 'stripe' then 'stripe' else 'hmac_sha256' end
where integration_id = 'stripe'
   or signature_type is null
   or signature_type not in ('hmac_sha256', 'stripe');

alter table public.webhooks
  drop constraint if exists webhooks_signature_type_check;
alter table public.webhooks
  add constraint webhooks_signature_type_check
  check (signature_type in ('hmac_sha256', 'stripe'));

create index if not exists idx_webhooks_provider_active
  on public.webhooks (integration_id, is_active)
  where is_active = true;

comment on column public.webhooks.signature_type is
  'Inbound signature protocol: FlowPilot HMAC-SHA256 or Stripe timestamped webhook signature.';
comment on column public.webhooks.event_types is
  'Optional provider event allowlist; empty means accept all event types for the configured endpoint.';
