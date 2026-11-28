-- Phase 3.3: limit which specific resources (a repository, a spreadsheet, a Notion database, an Airtable base)
-- an agent may touch, per integration. Stored next to the other agent tool policy columns (0082).
-- NULL = no resource limits (today's behaviour). Shape: {"github": ["acme/website"], "google_sheets": ["<id>"]}.
-- An integration with an entry may only be used on the listed resources; an integration without an entry is
-- not limited by this column. Enforced by the server, not the database; the column only bounds its shape.
ALTER TABLE public.ai_agent_settings ADD COLUMN IF NOT EXISTS tool_allowed_resources jsonb;
ALTER TABLE public.ai_agent_settings DROP CONSTRAINT IF EXISTS ai_agent_settings_tool_allowed_resources_valid;
ALTER TABLE public.ai_agent_settings ADD CONSTRAINT ai_agent_settings_tool_allowed_resources_valid
  CHECK (tool_allowed_resources IS NULL OR (jsonb_typeof(tool_allowed_resources) = 'object' AND pg_column_size(tool_allowed_resources) <= 16384));
COMMENT ON COLUMN public.ai_agent_settings.tool_allowed_resources IS 'NULL = no resource limits; an object maps an integration id to the only resources agent tools may use on it.';
