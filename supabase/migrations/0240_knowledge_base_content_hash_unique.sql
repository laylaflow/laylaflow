-- Duplicate uploads: one document per distinct text in a project. Each document stores a sha256 of its normalized
-- text in metadata.contentHash on every chunk; the unique index covers chunk 0 only, so a document is one entry.
-- Documents stored before this migration have no hash and are not affected.
-- The API checks first and refuses cleanly; this index makes the rule hold even for two simultaneous uploads.
--
-- Rollback: drop index if exists public.uq_knowledge_base_project_content_hash;
create unique index if not exists uq_knowledge_base_project_content_hash
  on public.knowledge_base (project_id, (metadata->>'contentHash'))
  where chunk_index = 0 and metadata ? 'contentHash';
