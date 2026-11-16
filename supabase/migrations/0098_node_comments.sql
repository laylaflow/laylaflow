-- 0098_node_comments.sql
-- Per-node comments — lets users add comments/notes to individual
-- nodes on the canvas. Like Google Docs comments on a workflow graph.
--
-- Strictly additive: a new table. No existing table is modified.
--
-- Comments are scoped to the workflow (not the org) so they travel
-- with the workflow when it's exported/imported. The author is
-- recorded for attribution.

create table if not exists node_comments (
  id text primary key default ('comment-' || replace(gen_random_uuid()::text, '-', '')),
  workflow_id text not null references workflows(id) on delete cascade,
  node_id text not null,
  author_id uuid references auth.users(id) on delete set null,
  author_name text not null default '',
  body text not null check (length(body) between 1 and 2000),
  -- Threading: null = top-level comment; otherwise the parent comment id.
  parent_id text references node_comments(id) on delete cascade,
  -- Status: 'open' | 'resolved'
  status text not null default 'open' check (status in ('open', 'resolved')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists node_comments_workflow_node_idx
  on node_comments (workflow_id, node_id, created_at);

create index if not exists node_comments_workflow_status_idx
  on node_comments (workflow_id, status)
  where status = 'open';

-- RLS: only org members can read/write comments for their workflows.
alter table node_comments enable row level security;

create policy node_comments_read
  on node_comments for select
  using (is_org_member((select org_id from projects where id = (select project_id from workflows where id = workflow_id))));

create policy node_comments_write
  on node_comments for insert
  with check (is_org_member((select org_id from projects where id = (select project_id from workflows where id = workflow_id))));

create policy node_comments_update
  on node_comments for update
  using (is_org_member((select org_id from projects where id = (select project_id from workflows where id = workflow_id))));
