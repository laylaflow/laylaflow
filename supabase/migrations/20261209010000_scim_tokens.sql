-- SCIM provisioning tokens. One active token per organization; stored as a SHA-256 digest, plaintext shown once.
CREATE TABLE IF NOT EXISTS public.scim_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- The owner/admin who issued it. SCIM acts as this person, so it stops working if they lose that role.
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_prefix text NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS scim_tokens_one_active_per_org ON public.scim_tokens(org_id) WHERE revoked_at IS NULL;
ALTER TABLE public.scim_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.scim_tokens FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.scim_tokens TO service_role;
COMMENT ON TABLE public.scim_tokens IS 'Hashed SCIM 2.0 provisioning tokens, one active per organization.';
