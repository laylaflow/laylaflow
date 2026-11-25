-- Per-organization model tiers (Fast / Balanced / Reasoning), set per provider.
-- Shape: {"anthropic":{"fast":"claude-haiku-5-5","reasoning":"claude-opus-5-5"}, ...}
-- The application validates every model against the price catalog before saving;
-- the database only enforces the outer shape and size so a bad write cannot grow a row.
CREATE TABLE IF NOT EXISTS public.ai_model_tiers (
  org_id text PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_model_tiers_mapping_shape CHECK (jsonb_typeof(mapping) = 'object' AND pg_column_size(mapping) <= 4096)
);

DROP TRIGGER IF EXISTS ai_model_tiers_set_updated_at ON public.ai_model_tiers;
CREATE TRIGGER ai_model_tiers_set_updated_at BEFORE UPDATE ON public.ai_model_tiers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.ai_model_tiers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_model_tiers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_model_tiers TO service_role;
COMMENT ON TABLE public.ai_model_tiers IS 'Optional per-organization mapping of model tiers (fast, balanced, reasoning) to models, per provider. No row = steps keep their own model.';
