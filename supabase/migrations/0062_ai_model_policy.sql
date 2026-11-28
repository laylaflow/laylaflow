-- Per-organization AI model policy (Phase 3 model routing and governance).
--
-- One optional row per organization. No row means "legacy behaviour": the
-- caller's chosen model is used and no automatic fallback ever happens. When a
-- row exists it is authoritative: only listed models may be used, fallback is
-- only to explicitly listed fallback models, and a per-request cost ceiling can
-- be set. Access is server-side only (service_role), matching the platform's
-- RLS lockdown model.

-- Model ids are "<provider>:<model>", e.g. "anthropic:claude-sonnet-5-5".
CREATE OR REPLACE FUNCTION public.ai_model_ids_valid(ids text[], max_items integer)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT ids IS NOT NULL
    AND cardinality(ids) <= max_items
    AND COALESCE((SELECT bool_and(id ~ '^(openai|anthropic|gemini|local):[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$') FROM unnest(ids) AS id), true)
    AND cardinality(ids) = (SELECT count(DISTINCT id) FROM unnest(ids) AS id)
$$;

CREATE TABLE IF NOT EXISTS public.ai_model_policies (
  org_id text PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- NULL = any model; an array (possibly empty) = only these models.
  allowed_models text[],
  fallback_enabled boolean NOT NULL DEFAULT false,
  -- Ordered; every entry must also be allowed, and fallback is only attempted
  -- when fallback_enabled is true.
  fallback_models text[] NOT NULL DEFAULT '{}',
  -- Estimated worst-case cost of one request, in micro-USD (1 USD = 1,000,000).
  max_cost_per_request_microusd bigint,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_model_policies_allowed_valid CHECK (allowed_models IS NULL OR public.ai_model_ids_valid(allowed_models, 50)),
  CONSTRAINT ai_model_policies_fallback_valid CHECK (public.ai_model_ids_valid(fallback_models, 10)),
  CONSTRAINT ai_model_policies_fallback_allowed CHECK (allowed_models IS NULL OR fallback_models <@ allowed_models),
  CONSTRAINT ai_model_policies_fallback_requires_flag CHECK (fallback_enabled OR cardinality(fallback_models) = 0),
  CONSTRAINT ai_model_policies_cost_positive CHECK (max_cost_per_request_microusd IS NULL OR max_cost_per_request_microusd BETWEEN 1 AND 1000000000000)
);

DROP TRIGGER IF EXISTS ai_model_policies_set_updated_at ON public.ai_model_policies;
CREATE TRIGGER ai_model_policies_set_updated_at BEFORE UPDATE ON public.ai_model_policies
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.ai_model_policies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_model_policies FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_model_policies TO service_role;
REVOKE ALL ON FUNCTION public.ai_model_ids_valid(text[], integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_model_ids_valid(text[], integer) TO service_role;
COMMENT ON TABLE public.ai_model_policies IS 'Optional per-organization allowlist, fallback list and cost ceiling for AI model routing. No row = legacy behaviour, no automatic fallback.';

-- Metadata-only record of which models were tried for an agent run (no prompts,
-- keys or tool data): [{"provider":"anthropic","model":"claude-sonnet-5-5","role":"primary","outcome":"failed","code":"PROVIDER_UNAVAILABLE"}, ...]
ALTER TABLE public.agent_runs ADD COLUMN IF NOT EXISTS routing jsonb;
ALTER TABLE public.agent_runs DROP CONSTRAINT IF EXISTS agent_runs_routing_shape;
ALTER TABLE public.agent_runs ADD CONSTRAINT agent_runs_routing_shape CHECK (
  routing IS NULL OR (jsonb_typeof(routing) = 'array' AND jsonb_array_length(routing) <= 6 AND pg_column_size(routing) <= 4096)
);
