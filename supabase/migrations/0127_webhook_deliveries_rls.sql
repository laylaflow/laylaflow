-- 0127_webhook_deliveries_rls.sql
--
-- AUDIT fix (L-2): webhook_deliveries was the only table in the schema
-- created without ENABLE ROW LEVEL SECURITY (0016). Privileges were already
-- revoked from public/anon/authenticated (0016 + the 0018 lockdown loop), so
-- this closes the last gap as defense in depth: even a future accidental
-- GRANT cannot expose provider payload bodies without a tenant policy.
alter table public.webhook_deliveries enable row level security;
