-- Record of every knowledge base upload attempt.
--
-- Before this, an upload that failed (provider error, budget reached, a request killed by a deploy)
-- left nothing behind except a toast the person may have missed. Each attempt now has a row:
--
--   processing : the request is reading and embedding the document
--   ready      : the document was stored (document_id and chunks are filled in)
--   failed     : it was refused or failed; `error` holds a message that is safe to show
--
-- A row stuck in processing (the request died) is marked failed when the list is read.
-- Service-role only: people see their own organization's rows through the API.
--
-- Rollback: drop table public.knowledge_ingestion_log;

create table if not exists public.knowledge_ingestion_log (
  id uuid primary key default gen_random_uuid(),
  org_id text not null,
  project_id text not null,
  source_path text not null,
  status text not null default 'processing' check (status in ('processing', 'ready', 'failed')),
  document_id text,
  chunks integer,
  error text,
  created_by text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists knowledge_ingestion_log_org_created_idx on public.knowledge_ingestion_log (org_id, created_at desc);

alter table public.knowledge_ingestion_log enable row level security;
revoke all on public.knowledge_ingestion_log from public, anon, authenticated;
grant select, insert, update, delete on public.knowledge_ingestion_log to service_role;
