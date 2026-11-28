-- Embedding models under the organization AI model policy.
--
-- NULL = any embedding model (existing policies keep working unchanged). An
-- array (possibly empty) = only these "<provider>:<model>" embedding models.
-- Kept separate from allowed_models so an existing chat allowlist neither
-- silently permits nor silently blocks embeddings.
ALTER TABLE public.ai_model_policies ADD COLUMN IF NOT EXISTS allowed_embedding_models text[];
ALTER TABLE public.ai_model_policies DROP CONSTRAINT IF EXISTS ai_model_policies_embedding_valid;
ALTER TABLE public.ai_model_policies ADD CONSTRAINT ai_model_policies_embedding_valid
  CHECK (allowed_embedding_models IS NULL OR public.ai_model_ids_valid(allowed_embedding_models, 20));
COMMENT ON COLUMN public.ai_model_policies.allowed_embedding_models IS 'NULL = any embedding model; otherwise only these provider:model embedding models. The per-request cost ceiling also applies to embeddings.';
