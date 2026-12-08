-- 0107_audit_chain_unique_tip.sql
-- Two audit entries written at the same moment could both read the same previous entry and both
-- claim it as their predecessor, which forks the chain and makes verification fail from then on.
-- Only one entry per organization may follow a given previous hash. The writer treats the unique
-- violation as "someone else got there first", re-reads the latest entry and tries again.

create unique index if not exists idx_audit_logs_chain_unique_prev
  on public.audit_logs (org_id, prev_hash)
  where entry_hash is not null;
