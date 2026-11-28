-- 0100_paystack_webhook_replay_guard.sql
-- Paystack webhook replay guard — records the sha256 hash of every accepted
-- Paystack webhook event so a replayed or retried delivery (same raw body)
-- is answered with 200 without processing the event again. Strictly
-- additive: new table only.

create table if not exists public.paystack_webhook_events (
  id uuid primary key default gen_random_uuid(),
  event_hash text not null unique,
  received_at timestamptz not null default now()
);

-- Service-role only — RLS is enabled with no policy, and every privilege is
-- revoked from public/anon/authenticated, so only the service-role key
-- (supabaseAdmin) can write or read this table. The browser anon key is rejected.
alter table public.paystack_webhook_events enable row level security;
revoke all on public.paystack_webhook_events from public, anon, authenticated;
grant select, insert, delete on public.paystack_webhook_events to service_role;

-- The retention cleanup in the webhook route deletes rows older than 90 days.
create index if not exists paystack_webhook_events_received_at_idx on public.paystack_webhook_events (received_at);
