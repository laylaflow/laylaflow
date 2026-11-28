-- Phase 3: organization switches for agent memory and delegation, and a
-- metadata-only record of delegated child runs. Server-side only (service_role).

-- One optional row per organization. No row = both features OFF: an
-- organization must turn them on explicitly.
CREATE TABLE IF NOT EXISTS public.ai_agent_settings (
  org_id text PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  memory_enabled boolean NOT NULL DEFAULT false,
  delegation_enabled boolean NOT NULL DEFAULT false,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS ai_agent_settings_set_updated_at ON public.ai_agent_settings;
CREATE TRIGGER ai_agent_settings_set_updated_at BEFORE UPDATE ON public.ai_agent_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.ai_agent_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_agent_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_agent_settings TO service_role;
COMMENT ON TABLE public.ai_agent_settings IS 'Per-organization switches for agent memory and delegation. No row = both off.';

-- Provenance for delegated child runs. Holds ids, depth, tool NAMES and outcome
-- only: never prompts, task text, tool arguments or results.
CREATE TABLE IF NOT EXISTS public.agent_delegation_runs (
  child_run_id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  parent_run_id text NOT NULL,
  depth integer NOT NULL,
  tool_names text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'running',
  error_code text,
  total_tokens integer,
  tool_calls integer,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CONSTRAINT agent_delegation_runs_depth_valid CHECK (depth BETWEEN 1 AND 2),
  CONSTRAINT agent_delegation_runs_status_valid CHECK (status IN ('running', 'completed', 'failed', 'refused')),
  CONSTRAINT agent_delegation_runs_tools_bounded CHECK (cardinality(tool_names) <= 20),
  CONSTRAINT agent_delegation_runs_error_code_bounded CHECK (error_code IS NULL OR char_length(error_code) <= 80),
  CONSTRAINT agent_delegation_runs_tokens_valid CHECK ((total_tokens IS NULL OR total_tokens >= 0) AND (tool_calls IS NULL OR tool_calls >= 0)),
  CONSTRAINT agent_delegation_runs_finished_state CHECK ((status = 'running') = (finished_at IS NULL))
);
CREATE INDEX IF NOT EXISTS agent_delegation_runs_org_parent_idx ON public.agent_delegation_runs (org_id, parent_run_id);

ALTER TABLE public.agent_delegation_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agent_delegation_runs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.agent_delegation_runs TO service_role;
COMMENT ON TABLE public.agent_delegation_runs IS 'Metadata-only provenance of delegated child agent runs (no prompts or tool data).';
