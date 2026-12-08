-- 0206_workflow_files.sql
-- Files that move between workflow steps: a CSV a step builds, a PDF a step downloads, an email
-- attachment. The bytes live in a private Storage bucket; this table is the index and the owner
-- record. A workflow passes a small reference ({ __file, id, name, mimeType, size }), never the bytes.
-- Files expire (default 7 days, at most 30) and are removed by the worker's sweep.

insert into storage.buckets (id, name, public, file_size_limit)
values ('workflow-files', 'workflow-files', false, 10485760)
on conflict (id) do nothing;

create policy workflow_files_storage_service_role on storage.objects
  for all
  to service_role
  using (bucket_id = 'workflow-files')
  with check (bucket_id = 'workflow-files');

create table if not exists public.workflow_files (
  id text primary key,
  org_id text not null references public.organizations(id) on delete cascade,
  project_id text references public.projects(id) on delete set null,
  execution_id text references public.executions(id) on delete set null,
  name text not null check (length(name) between 1 and 200),
  mime_type text not null default 'application/octet-stream' check (length(mime_type) <= 100),
  size_bytes integer not null check (size_bytes >= 0 and size_bytes <= 10485760),
  sha256 text not null check (length(sha256) = 64),
  storage_path text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create index if not exists workflow_files_org_idx on public.workflow_files (org_id, created_at desc);
create index if not exists workflow_files_expiry_idx on public.workflow_files (expires_at);
create index if not exists workflow_files_execution_idx on public.workflow_files (execution_id) where execution_id is not null;

alter table public.workflow_files enable row level security;
revoke all on public.workflow_files from anon, authenticated;

create or replace function public.workflow_files_usage(p_org_id text)
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(size_bytes), 0)::bigint from public.workflow_files where org_id = p_org_id and expires_at > now();
$$;

revoke all on function public.workflow_files_usage(text) from public, anon, authenticated;
grant execute on function public.workflow_files_usage(text) to service_role;
