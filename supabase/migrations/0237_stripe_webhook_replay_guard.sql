-- Replay guard for the Stripe billing webhook, same contract as the Flutterwave and Paystack guards
-- (0100, 0105): the sha256 of every accepted raw body, so a retried or replayed delivery is answered 200
-- without processing again. Service-role only.

create table if not exists public.stripe_webhook_events (
  id uuid primary key default gen_random_uuid(),
  event_hash text not null unique,
  received_at timestamptz not null default now()
);

alter table public.stripe_webhook_events enable row level security;
revoke all on public.stripe_webhook_events from public, anon, authenticated;
grant select, insert, delete on public.stripe_webhook_events to service_role;

create index if not exists stripe_webhook_events_received_at_idx on public.stripe_webhook_events (received_at);
