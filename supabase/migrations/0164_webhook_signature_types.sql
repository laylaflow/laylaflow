-- The webhooks.signature_type check only allowed hmac_sha256/stripe/github/shopify,
-- but the API and ingress also create and verify telegram and paypal endpoints,
-- and now Meta (WhatsApp Cloud / Instagram / Messenger). Widen it additively.
alter table public.webhooks drop constraint if exists webhooks_signature_type_check;
alter table public.webhooks
  add constraint webhooks_signature_type_check
  check (signature_type in (
    'hmac_sha256', 'stripe', 'github', 'shopify', 'telegram', 'paypal', 'meta',
    'calendly', 'typeform', 'twilio', 'razorpay', 'bigcommerce',
    'mailchimp', 'klaviyo', 'intercom', 'webflow'
  ));
