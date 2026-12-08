-- Event triggers (polling) — the framework behind the `event_trigger` node.
--
-- LaylaFlow could only start a workflow three ways (webhook, manual, schedule).
-- This table starts workflows when something happens in an app: the worker
-- polls a provider (Gmail new email, Google Sheets new row, GitHub new issue)
-- through the existing connector HTTP path, and every new provider event
-- becomes exactly one execution through startExecution's existing
-- trigger_idempotency_key dedupe.
--
-- Design mirrors workflow_schedules + claim_due_schedules (migrations 0027 /
-- 0031) deliberately: one claim RPC with skip-locked candidates, abandoned
-- claims recovered after five minutes, and commit-only-with-claim-token
-- fencing. There is no second scheduler or queue — the polling sweep runs on
-- the existing execution worker like runDueSchedules.
--
-- Sync lives in src/services/event-trigger-sync.ts (validate time, persisting
-- path only); polling lives in src/services/event-trigger-poller.ts.

create table if not exists workflow_event_triggers (
  id text primary key default ('evt-' || replace(gen_random_uuid()::text, '-', '')),
  workflow_id text not null references workflows(id) on delete cascade,
  org_id text not null references organizations(id) on delete cascade,
  node_id text not null,
  integration text not null check (integration in ('gmail', 'google_sheets', 'github')),
  event text not null check (event in ('new_email', 'new_row', 'new_issue')),
  credential_id text references credentials(id) on delete set null,
  config jsonb not null default '{}'::jsonb,
  enabled boolean not null default true,
  poll_interval_seconds integer not null default 300 check (poll_interval_seconds between 60 and 3600),
  cursor jsonb,
  next_poll_at timestamptz,
  last_polled_at timestamptz,
  last_error text check (length(last_error) <= 500),
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  claimed_at timestamptz,
  claimed_for timestamptz,
  claim_token uuid,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(workflow_id, node_id)
);

comment on table workflow_event_triggers is 'Per-node polling trigger state. One row per (workflow, node); cursor/next_poll_at drive the worker sweep; claimed_at/claim_token fence commits exactly like workflow_schedules.';
comment on column workflow_event_triggers.cursor is 'Provider-specific resume position (baseline on first poll, then advanced after each delivered event). Never contains credential material.';
comment on column workflow_event_triggers.last_error is 'Plain short human-readable reason for the latest failure. No secrets, tokens or headers.';
comment on column workflow_event_triggers.claimed_at is 'When a worker claimed this trigger for a poll; claims older than five minutes are abandoned and recoverable.';
comment on column workflow_event_triggers.claim_token is 'Fencing token: cursor/failure commits are only honored when they carry the claim still stored on the row.';

create index if not exists idx_workflow_event_triggers_claim_recovery
  on public.workflow_event_triggers(enabled, next_poll_at, claimed_at);
create index if not exists idx_workflow_event_triggers_org_enabled
  on public.workflow_event_triggers(org_id, enabled);

alter table public.workflow_event_triggers enable row level security;

-- The API is the only mutation/data plane. No direct client table privileges
-- (same posture as workflow_schedules in 0027).
revoke all on public.workflow_event_triggers from public, anon, authenticated;
grant all on public.workflow_event_triggers to service_role;

-- Claim due triggers for polling. Skip-locked, bounded; a claim older than
-- five minutes is abandoned and reclaimed. Returns the claim token the worker
-- must present on every subsequent commit (fencing).
create or replace function public.claim_due_event_triggers(p_limit integer default 50)
returns table(
  id text,
  workflow_id text,
  org_id text,
  node_id text,
  integration text,
  event text,
  credential_id text,
  config jsonb,
  poll_interval_seconds integer,
  cursor jsonb,
  consecutive_failures integer,
  claim_token uuid
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  return query
  with candidates as (
    select t.id
    from public.workflow_event_triggers t
    where t.enabled = true
      and (t.next_poll_at is null or t.next_poll_at <= now())
      and (t.claimed_at is null or t.claimed_at < now() - interval '5 minutes')
    order by coalesce(t.next_poll_at, to_timestamp(0)), t.created_at
    for update skip locked
    limit greatest(1, least(coalesce(p_limit, 50), 200))
  )
  update public.workflow_event_triggers t
  set claimed_for = coalesce(t.claimed_for, t.next_poll_at, now()),
      claimed_at = now(),
      claim_token = gen_random_uuid(),
      updated_at = now()
  from candidates c
  where t.id = c.id
  returning t.id, t.workflow_id, t.org_id, t.node_id, t.integration, t.event,
    t.credential_id, t.config, t.poll_interval_seconds, t.cursor, t.consecutive_failures, t.claim_token;
end;
$$;

revoke all on function public.claim_due_event_triggers(integer) from public, anon, authenticated;
grant execute on function public.claim_due_event_triggers(integer) to service_role;

do $$
begin
  if not exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'workflow_event_triggers'
  ) then
    raise exception 'FAIL: workflow_event_triggers must exist';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'workflow_event_triggers'
      and column_name = 'cursor' and data_type = 'jsonb'
  ) then
    raise exception 'FAIL: workflow_event_triggers.cursor must exist as jsonb';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.workflow_event_triggers'::regclass
      -- pg_get_constraintdef formats keywords in upper case ("UNIQUE (...)"),
      -- so a case-sensitive like '%unique%' never matches.
      and lower(pg_get_constraintdef(oid)) like '%unique%'
      and lower(pg_get_constraintdef(oid)) like '%workflow_id%node_id%'
  ) then
    raise exception 'FAIL: workflow_event_triggers must have unique(workflow_id, node_id)';
  end if;
  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'claim_due_event_triggers'
  ) then
    raise exception 'FAIL: public.claim_due_event_triggers must exist';
  end if;
  if not exists (
    select 1 from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'workflow_event_triggers' and c.relrowsecurity = true
  ) then
    raise exception 'FAIL: workflow_event_triggers must have row level security enabled';
  end if;
end $$;
