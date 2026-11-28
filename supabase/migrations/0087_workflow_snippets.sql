-- Reusable groups of workflow steps, shared inside one organization.
-- Nodes are stored already scrubbed by the API (no saved-connection ids, no pinned samples,
-- secret-looking values redacted). Service role only, like the other workflow tables.
create table if not exists public.workflow_snippets (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id) on delete cascade,
  created_by uuid not null,
  name text not null check (char_length(name) between 1 and 100),
  description text not null default '' check (char_length(description) <= 500),
  nodes jsonb not null,
  edges jsonb not null default '[]'::jsonb,
  node_count integer not null check (node_count between 1 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint workflow_snippets_nodes_size check (pg_column_size(nodes) <= 262144),
  constraint workflow_snippets_edges_size check (pg_column_size(edges) <= 65536)
);
create unique index if not exists workflow_snippets_org_name_idx on public.workflow_snippets(org_id, lower(name));
create index if not exists workflow_snippets_org_created_idx on public.workflow_snippets(org_id, created_at desc);
alter table public.workflow_snippets enable row level security;
revoke all on public.workflow_snippets from anon, authenticated;
comment on table public.workflow_snippets is 'Organization-shared groups of workflow steps that can be inserted into any workflow.';
