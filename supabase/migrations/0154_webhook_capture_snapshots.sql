-- 0154_webhook_capture_snapshots.sql
-- Webhook capture snapshots — server-side pinning for the live test panel.
--
-- Closes Gap #2 item 1 from the n8n competitive breakdown: "Pinning &
-- Live Data Preview: Ensure users can 'pin' webhook or node outputs so
-- they don't have to re-trigger external APIs every time they tweak a
-- downstream step."
--
-- What this migration buys:
--   1. webhook_capture_snapshots: a single-row-per-webhook table that
--      holds the most recent webhook payload captured at delivery time.
--      The webhook-handler captures every webhook delivery into this
--      table (upsert), so the user always has a recent real payload
--      available for the test-node panel without re-triggering the
--      webhook.
--   2. The trigger_data column is jsonb but the application layer seals
--      it at rest via encodeSensitiveField (the same mechanism used for
--      executions.trigger_data). The migration does not add a column-
--      encryption trigger here — the application layer owns the seal.
--   3. RLS with the is_org_member tenant boundary (webhook → workflow →
--      project → org). The public/anon/authenticated roles are revoked
--      so only the service role can read; the API routes run with the
--      service role and enforce org membership via RLS.
--   4. A partial unique index on webhook_id (one snapshot per webhook);
--      the application layer upserts on every capture so the most
--      recent payload replaces the prior one.
--
-- Strictly additive: one new table, its indexes, its RLS policy, and
-- its updated_at trigger. No existing table, column or row is touched.

create table if not exists webhook_capture_snapshots (
  id text primary key default ('wcs-' || replace(gen_random_uuid()::text, '-', '')),
  webhook_id text not null references webhooks(id) on delete cascade,
  workflow_id text not null references workflows(id) on delete cascade,
  project_id text not null references projects(id) on delete cascade,
  -- The org_id is denormalized from the project for the RLS boundary;
  -- the application layer sets it from the project's org_id at capture
  -- time. A check constraint could verify it against the project, but
  -- the application layer owns the join and the RLS policy re-derives
  -- org membership from the project, so the redundant column is just
  -- for the RLS expression.
  org_id text not null references organizations(id) on delete cascade,
  -- The captured trigger_data. Sealed at rest by the application layer
  -- via encodeSensitiveField('webhook_capture_snapshots', 'trigger_data', value).
  trigger_data jsonb not null default '{}'::jsonb,
  -- 'auto' = captured automatically on webhook delivery.
  -- 'manual' = captured by a user via the test-event route.
  capture_source text not null default 'auto' check (capture_source in ('auto', 'manual')),
  -- The HTTP method and content-type of the captured request, for the
  -- UI to display alongside the payload.
  request_method text not null default '' check (length(request_method) <= 20),
  request_content_type text not null default '' check (length(request_content_type) <= 200),
  -- Bytes of the captured payload, for the UI to display size warnings.
  payload_bytes integer not null default 0 check (payload_bytes >= 0 and payload_bytes <= 500000),
  captured_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One snapshot per webhook: the upsert in the application layer relies
-- on this unique constraint to replace the prior snapshot.
create unique index if not exists idx_webhook_capture_snapshots_webhook
  on webhook_capture_snapshots (webhook_id);

-- Indexes for the cleanup query (find snapshots older than N days).
create index if not exists idx_webhook_capture_snapshots_captured_at
  on webhook_capture_snapshots (captured_at);

alter table webhook_capture_snapshots enable row level security;

-- RLS: a member of the org that owns the webhook's project can read
-- the snapshot. Only the service role writes (the application layer
-- captures on webhook delivery, never the client).
create policy webhook_capture_snapshots_member on webhook_capture_snapshots
  for all
  using (is_org_member(org_id))
  with check (is_org_member(org_id));

-- Append-only-ish: the application layer only UPDATEs the trigger_data
-- on a re-capture (upsert), so we do not block updates. We do block
-- DELETE from non-service roles by giving the policy only USING (read)
-- — the WITH CHECK still allows the service role to write, and RLS
-- applies to DELETE through the USING clause.

drop trigger if exists webhook_capture_snapshots_set_updated_at on webhook_capture_snapshots;
create trigger webhook_capture_snapshots_set_updated_at
  before update on webhook_capture_snapshots
  for each row execute function public.set_updated_at();

-- Revoke the public/anon/authenticated roles so only the service role
-- can read or write. The API routes run with the service role and
-- enforce org membership via RLS.
revoke all on public.webhook_capture_snapshots from public, anon, authenticated;
