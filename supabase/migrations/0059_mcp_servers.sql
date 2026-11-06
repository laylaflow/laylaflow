-- Per-organization registry of external MCP servers that FlowPilot can call as
-- a client. The credential, when present, is encrypted with the same vault key
-- as other credentials and is never returned by the API. Access is server-side
-- only (service_role), matching the platform's RLS lockdown model.
CREATE TABLE IF NOT EXISTS public.mcp_servers (
  id text PRIMARY KEY DEFAULT ('mcp-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  key text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9_-]{1,79}$'),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  server_url text NOT NULL CHECK (char_length(server_url) <= 500 AND server_url ~ '^https://'),
  auth_type text NOT NULL DEFAULT 'none' CHECK (auth_type IN ('none', 'bearer_token', 'api_key')),
  auth_header_name text CHECK (auth_header_name IS NULL OR auth_header_name ~ '^[A-Za-z][A-Za-z0-9-]{0,63}$'),
  encrypted_auth text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mcp_servers_org_key_unique UNIQUE (org_id, key),
  CONSTRAINT mcp_servers_auth_consistency CHECK (
    (auth_type = 'none' AND encrypted_auth IS NULL AND auth_header_name IS NULL)
    OR (auth_type = 'bearer_token' AND encrypted_auth IS NOT NULL AND auth_header_name IS NULL)
    OR (auth_type = 'api_key' AND encrypted_auth IS NOT NULL AND auth_header_name IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS mcp_servers_org_updated_idx ON public.mcp_servers (org_id, updated_at DESC);

DROP TRIGGER IF EXISTS mcp_servers_set_updated_at ON public.mcp_servers;
CREATE TRIGGER mcp_servers_set_updated_at BEFORE UPDATE ON public.mcp_servers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.mcp_servers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mcp_servers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mcp_servers TO service_role;
COMMENT ON TABLE public.mcp_servers IS 'External MCP servers an organization has registered for FlowPilot to call. encrypted_auth uses the credential vault key.';
