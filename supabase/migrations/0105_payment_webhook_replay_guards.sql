-- 0105_payment_webhook_replay_guards.sql
-- Replay guards and initiation ledger for the Flutterwave and M-Pesa (Daraja)
-- payment rails, mirroring 0100_paystack_webhook_replay_guard.sql. Strictly
-- additive: new tables only.
--
-- - flutterwave_webhook_events / mpesa_callback_events: the sha256 of every
--   accepted raw webhook body. A retried or replayed delivery (same bytes) is
--   answered 200 without processing again.
-- - mpesa_stk_requests: the org-bound ledger of issued STK pushes. A callback
--   is only processed when its CheckoutRequestID matches a row we issued
--   ourselves, and the row carries the org/plan so a forged or mismatched
--   callback can never grant a plan.

create table if not exists public.flutterwave_webhook_events (
  id uuid primary key default gen_random_uuid(),
  event_hash text not null unique,
  received_at timestamptz not null default now()
);

create table if not exists public.mpesa_callback_events (
  id uuid primary key default gen_random_uuid(),
  event_hash text not null unique,
  received_at timestamptz not null default now()
);

create table if not exists public.mpesa_stk_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  checkout_request_id text not null unique,
  merchant_request_id text not null default '',
  phone text not null,
  plan text not null,
  amount numeric not null,
  currency text not null default 'KES',
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Service-role only — RLS enabled with no policy, every privilege revoked
-- from public/anon/authenticated, so only the service-role key (supabaseAdmin)
-- can read or write these. The browser anon key is rejected.
alter table public.flutterwave_webhook_events enable row level security;
alter table public.mpesa_callback_events enable row level security;
alter table public.mpesa_stk_requests enable row level security;

revoke all on public.flutterwave_webhook_events from public, anon, authenticated;
revoke all on public.mpesa_callback_events from public, anon, authenticated;
revoke all on public.mpesa_stk_requests from public, anon, authenticated;

grant select, insert, delete on public.flutterwave_webhook_events to service_role;
grant select, insert, delete on public.mpesa_callback_events to service_role;
grant select, insert, update, delete on public.mpesa_stk_requests to service_role;

-- Retention cleanup (same 90-day policy as the Paystack guard).
create index if not exists flutterwave_webhook_events_received_at_idx on public.flutterwave_webhook_events (received_at);
create index if not exists mpesa_callback_events_received_at_idx on public.mpesa_callback_events (received_at);
create index if not exists mpesa_stk_requests_org_idx on public.mpesa_stk_requests (org_id, created_at);
