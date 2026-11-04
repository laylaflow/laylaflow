-- Scoped service API tokens. Tokens are stored as SHA-256 digests only; the
-- plaintext is returned exactly once by the issuance endpoint.
CREATE TABLE IF NOT EXISTS public.api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  token_prefix text NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  scopes text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 20),
  expires_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT api_tokens_expiry_future CHECK (expires_at IS NULL OR expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS api_tokens_org_created_idx ON public.api_tokens(org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS api_tokens_user_active_idx ON public.api_tokens(user_id, org_id) WHERE revoked_at IS NULL;
ALTER TABLE public.api_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.api_tokens FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.api_tokens TO service_role;
COMMENT ON TABLE public.api_tokens IS 'Hashed scoped service API tokens; plaintext is never persisted.';
