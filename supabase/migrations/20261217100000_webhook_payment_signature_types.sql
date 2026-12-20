-- Payment triggers verify Paystack (x-paystack-signature) and Flutterwave (verif-hash) webhooks natively.
-- Widen the webhooks.signature_type check additively, keeping every existing value.
alter table public.webhooks drop constraint if exists webhooks_signature_type_check;
alter table public.webhooks
  add constraint webhooks_signature_type_check
  check (signature_type in (
    'hmac_sha256', 'stripe', 'github', 'shopify', 'telegram', 'paypal', 'meta',
    'calendly', 'typeform', 'twilio', 'razorpay', 'bigcommerce',
    'mailchimp', 'klaviyo', 'intercom', 'webflow', 'paystack', 'flutterwave'
  ));
