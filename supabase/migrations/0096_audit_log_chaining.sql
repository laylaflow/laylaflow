-- 0096_audit_log_chaining.sql
-- Audit log hash chaining — adds entry_hash and prev_hash columns to
-- audit_logs so each entry is cryptographically linked to the previous
-- one. This makes tamper-evident logging possible for SOC 2 / ISO 27001
-- compliance: if someone modifies or deletes a row, the chain breaks
-- and the tampering is detectable.
--
-- Strictly additive: adds two nullable columns. No existing column is
-- modified, no data is migrated. The existing writeAuditLog function
-- continues to work unchanged (prev_hash and entry_hash will be NULL
-- for existing rows). The new writeChainedAuditLog function populates
-- them.

alter table audit_logs
  add column if not exists entry_hash text,
  add column if not exists prev_hash text;

-- Index for fast chain verification (find the previous entry for a given org).
create index if not exists idx_audit_logs_org_created_chain
  on audit_logs (org_id, created_at desc)
  where entry_hash is not null;
