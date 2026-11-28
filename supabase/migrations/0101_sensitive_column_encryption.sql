-- Sensitive-column encryption wiring (roadmap item: encrypt sensitive columns at rest).
--
-- The application layer now seals executions.trigger_data/context/error,
-- node_executions.input/output/error and audit_logs.metadata with AES-256-GCM
-- (see src/services/data-encryption.ts, encodeSensitiveField/decodeSensitiveField)
-- whenever DATA_ENCRYPTION_KEY is configured. Readers accept both envelope
-- strings and legacy plaintext rows, so this migration is safe to apply BEFORE
-- the key is set and rows migrate gradually.
--
-- executions.trigger_data is additionally queried server-side with
-- `trigger_data->>'parentExecutionId'` semantics to enumerate and deduplicate
-- sub-workflow child executions. JSONB containment queries cannot match inside
-- ciphertext, so those two lookups move to dedicated plaintext columns:
--
--   executions.parent_execution_id  — set alongside trigger_data on insert
--   executions.parent_node_id       — set alongside trigger_data on insert
--
-- The backfill copies the relationship out of existing PLAINTEXT trigger_data
-- rows. Rows already written encrypted (key configured before this migration)
-- cannot be backfilled by SQL — their parent linkage still lives in the
-- envelope; a maintenance re-encryption job with the app key can recover it.
-- Deploy order that avoids any window: apply this migration, then set
-- DATA_ENCRYPTION_KEY. While the key is unset the app writes plaintext and the
-- backfilled columns stay authoritative for child lookups.

alter table public.executions
  add column if not exists parent_execution_id text;
alter table public.executions
  add column if not exists parent_node_id text;

-- Backfill from plaintext trigger_data (idempotent; re-runs no-op on already
-- migrated rows). `->>` on an envelope string yields null, so encrypted rows
-- are naturally skipped rather than corrupted.
update public.executions
set parent_execution_id = trigger_data->>'parentExecutionId',
    parent_node_id = trigger_data->>'parentNodeId'
where trigger_data ? 'parentExecutionId'
  and parent_execution_id is null;

create index if not exists executions_parent_execution_id_idx
  on public.executions (parent_execution_id)
  where parent_execution_id is not null;

-- Subflow dedup reads both columns together for one parent node.
create index if not exists executions_parent_node_lookup_idx
  on public.executions (parent_execution_id, parent_node_id)
  where parent_execution_id is not null;
