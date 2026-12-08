-- 0218_office_agent_tool_grants_actor.sql
-- Who granted an AI Employee its apps. A desk uses its granted apps as that person, and only while they are
-- still an active owner or admin. Re-saving the grants records the person who saved them.

alter table public.office_agent_tool_grants add column if not exists granted_by uuid;
