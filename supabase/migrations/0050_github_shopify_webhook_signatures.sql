-- Extend provider-aware webhook triggers to native GitHub and Shopify signatures.
-- Existing generic HMAC and Stripe endpoints keep their current protocols.
alter table public.webhooks
  drop constraint if exists webhooks_signature_type_check;

alter table public.webhooks
  add constraint webhooks_signature_type_check
  check (signature_type in ('hmac_sha256', 'stripe', 'github', 'shopify'));

comment on column public.webhooks.signature_type is
  'Inbound signature protocol: LaylaFlow HMAC-SHA256, Stripe timestamped signature, GitHub X-Hub-Signature-256, or Shopify X-Shopify-Hmac-Sha256.';
