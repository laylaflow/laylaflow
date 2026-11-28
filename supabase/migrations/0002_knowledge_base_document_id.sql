-- Forward-compatible migration for existing deployments.
alter table public.knowledge_base
  add column if not exists document_id text;

update public.knowledge_base
set document_id = 'doc-' || md5(project_id || ':' || source_path)
where document_id is null;

alter table public.knowledge_base
  alter column document_id set not null;

create index if not exists idx_knowledge_base_document
  on public.knowledge_base(project_id, document_id, chunk_index);
