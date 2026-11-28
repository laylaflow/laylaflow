-- Phase 3.3: organization policy for what an agent run may use. Stored next to the existing agent switches
-- (ai_agent_settings). No row, or a row with these columns left at their defaults, means "no extra
-- restriction": behaviour is unchanged until an owner or admin sets something. Service role only.

ALTER TABLE public.ai_agent_settings
  ADD COLUMN IF NOT EXISTS tool_allowed_integrations text[],
  ADD COLUMN IF NOT EXISTS tool_mcp_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS tool_proposals_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS tool_max_calls integer,
  ADD COLUMN IF NOT EXISTS tool_max_iterations integer;

ALTER TABLE public.ai_agent_settings
  DROP CONSTRAINT IF EXISTS ai_agent_settings_tool_allowed_integrations_valid,
  DROP CONSTRAINT IF EXISTS ai_agent_settings_tool_max_calls_valid,
  DROP CONSTRAINT IF EXISTS ai_agent_settings_tool_max_iterations_valid;
ALTER TABLE public.ai_agent_settings
  ADD CONSTRAINT ai_agent_settings_tool_allowed_integrations_valid
    CHECK (tool_allowed_integrations IS NULL OR cardinality(tool_allowed_integrations) <= 50),
  ADD CONSTRAINT ai_agent_settings_tool_max_calls_valid CHECK (tool_max_calls IS NULL OR tool_max_calls BETWEEN 1 AND 100),
  ADD CONSTRAINT ai_agent_settings_tool_max_iterations_valid CHECK (tool_max_iterations IS NULL OR tool_max_iterations BETWEEN 1 AND 20);

COMMENT ON COLUMN public.ai_agent_settings.tool_allowed_integrations IS 'NULL = any integration; an array (possibly empty) = only these integrations may be used by agent tools.';
COMMENT ON COLUMN public.ai_agent_settings.tool_max_calls IS 'Max data-touching tool calls for one agent run including its sub-agents. NULL = no extra limit.';
