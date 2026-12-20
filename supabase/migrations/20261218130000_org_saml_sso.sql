-- Enterprise SAML single sign-on groundwork. An organization can register its identity
-- provider (Okta, Entra ID, OneLogin...) with Supabase Auth through the admin SSO API and
-- can require every member to sign in through it. The connection rows here are the
-- organization's own bookkeeping of what was registered remotely: they hold the provider
-- id Supabase returned, the identity provider's entity id, the email domains routed to
-- that provider, and who registered it. Nothing here holds IdP secrets — metadata is
-- handed straight to Supabase Auth and never stored by LaylaFlow.
--
-- Enforcement is a flag on the organization itself (organizations.require_sso): when it
-- is on, an API token whose authentication-method claim does not prove a single-sign-on
-- session is refused for that organization's routes. Enabling is refused while no active
-- connection exists, and removing the last active connection is refused while the flag
-- is on, so the requirement can never be switched on with nothing behind it and no one
-- can cut the only way in.

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS require_sso boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.organizations.require_sso IS
  'When true, members must sign in through one of the organization''s SAML connections; a password, magic-link or social token is refused for the organization''s API.';

CREATE TABLE IF NOT EXISTS public.org_saml_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  provider_id text NOT NULL,
  idp_entity_id text NOT NULL DEFAULT '',
  domains text[] NOT NULL DEFAULT '{}',
  display_name text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, provider_id)
);
COMMENT ON TABLE public.org_saml_connections IS
  'LaylaFlow''s record of SAML identity providers registered with Supabase Auth for an organization. No IdP secrets are stored here.';
ALTER TABLE public.org_saml_connections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.org_saml_connections FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.org_saml_connections TO service_role;

CREATE INDEX IF NOT EXISTS org_saml_connections_org_idx ON public.org_saml_connections (org_id);
