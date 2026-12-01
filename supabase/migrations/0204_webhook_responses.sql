-- 0204_webhook_responses.sql
-- "Respond to Webhook" node: the reply a workflow wants to send back to the caller of its webhook.
-- The node writes one row per execution (first write wins); the webhook endpoint, which is
-- waiting for it, reads it and sends it as the HTTP response. Rows go away with their execution.

create table if not exists public.webhook_responses (
  execution_id text primary key references public.executions(id) on delete cascade,
  org_id text not null,
  status integer not null check (status between 200 and 599),
  headers jsonb not null default '{}'::jsonb,
  body text not null default '' check (octet_length(body) <= 262144),
  content_type text not null default 'application/json' check (length(content_type) <= 100),
  created_at timestamptz not null default now()
);

create index if not exists webhook_responses_created_idx on public.webhook_responses (created_at);

alter table public.webhook_responses enable row level security;
revoke all on public.webhook_responses from anon, authenticated;
