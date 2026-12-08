-- 0215_office_blueprint_conversations.sql
-- Conversation sessions for the conversation trigger: one row per (org, channel,
-- customer) chat that stays active for 24 hours after the last message. Every
-- inbound customer message lands here before the fast-path check or the pipeline
-- run, so replies and run outcomes can be traced back to the conversation.
-- Service-role only: sessions are written by the webhook route and the pipeline
-- executor; end users never read them through the API.

create table if not exists public.office_blueprint_conversations (
  id text primary key default ('obc-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  workflow_id text references public.workflows(id) on delete set null,
  customer_id text not null,
  channel text not null,
  credential_id text references public.credentials(id) on delete set null,
  status text not null default 'active' check (status in ('active', 'expired', 'closed')),
  messages jsonb not null default '[]'::jsonb,
  message_count integer not null default 0 check (message_count >= 0),
  active_run_id text,
  created_at timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours')
);

-- The session lookup path: find the newest active session for a chat.
create index if not exists office_blueprint_conversations_lookup_idx
  on public.office_blueprint_conversations (org_id, channel, customer_id, status, created_at desc);
-- The expiry sweep path: expire sessions whose window has closed.
create index if not exists office_blueprint_conversations_expiry_idx
  on public.office_blueprint_conversations (expires_at)
  where status = 'active';
-- Trace a session back to the run that is answering it.
create index if not exists office_blueprint_conversations_active_run_idx
  on public.office_blueprint_conversations (active_run_id)
  where active_run_id is not null;

alter table public.office_blueprint_conversations enable row level security;
revoke all on public.office_blueprint_conversations from anon, authenticated;
