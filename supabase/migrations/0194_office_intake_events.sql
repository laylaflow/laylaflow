-- 0194_office_intake_events.sql
-- Virtual Office intake: remember every event the intake webhook accepted, per organization, so the same event
-- delivered twice (a provider retry, a double click on "Send sample", a replayed request) starts ONE run, not two.
-- Strictly additive: new table only.

create table if not exists public.office_intake_events (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id) on delete cascade,
  -- The sender's own event id when it sends one (Idempotency-Key / X-Event-Id / payload id), otherwise a hash of the body.
  event_key text not null check (length(event_key) between 1 and 200),
  -- The run this event started. Null while the run is being created.
  run_id text,
  received_at timestamptz not null default now(),
  unique (org_id, event_key)
);

-- Service-role only: RLS on with no policy, every privilege revoked from public/anon/authenticated.
alter table public.office_intake_events enable row level security;
revoke all on public.office_intake_events from public, anon, authenticated;
grant select, insert, update, delete on public.office_intake_events to service_role;

-- Retention cleanup deletes old rows by received_at.
create index if not exists office_intake_events_received_at_idx on public.office_intake_events (received_at);
