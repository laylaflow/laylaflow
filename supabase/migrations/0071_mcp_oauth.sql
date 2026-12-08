-- OAuth sign-in for remote MCP servers. ONE organization-level connection per server, made by an
-- owner or admin. Tokens are encrypted with the credential vault key and are only ever read
-- server-side (service_role). Changing a server's URL or authentication type, or deleting it,
-- clears every token and pending sign-in at the database level, so no code path can forget.
ALTER TABLE public.mcp_servers DROP CONSTRAINT IF EXISTS mcp_servers_auth_type_check;
ALTER TABLE public.mcp_servers ADD CONSTRAINT mcp_servers_auth_type_check CHECK (auth_type IN ('none', 'bearer_token', 'api_key', 'oauth'));
ALTER TABLE public.mcp_servers DROP CONSTRAINT IF EXISTS mcp_servers_auth_consistency;
ALTER TABLE public.mcp_servers ADD CONSTRAINT mcp_servers_auth_consistency CHECK (
  (auth_type = 'none' AND encrypted_auth IS NULL AND auth_header_name IS NULL)
  OR (auth_type = 'bearer_token' AND encrypted_auth IS NOT NULL AND auth_header_name IS NULL)
  OR (auth_type = 'api_key' AND encrypted_auth IS NOT NULL AND auth_header_name IS NOT NULL)
  -- OAuth tokens live in mcp_oauth_connections, never in encrypted_auth.
  OR (auth_type = 'oauth' AND encrypted_auth IS NULL AND auth_header_name IS NULL)
);

CREATE TABLE IF NOT EXISTS public.mcp_oauth_connections (
  server_id text PRIMARY KEY REFERENCES public.mcp_servers(id) ON DELETE CASCADE,
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  server_url text NOT NULL,
  issuer text NOT NULL CHECK (issuer ~ '^https://'),
  authorization_endpoint text NOT NULL CHECK (authorization_endpoint ~ '^https://'),
  token_endpoint text NOT NULL CHECK (token_endpoint ~ '^https://'),
  resource text NOT NULL CHECK (resource ~ '^https://'),
  token_auth_methods text[] NOT NULL DEFAULT '{}',
  client_id text NOT NULL CHECK (char_length(client_id) BETWEEN 1 AND 512),
  encrypted_client_secret text,
  encrypted_tokens text,
  access_token_expires_at timestamptz,
  token_version integer NOT NULL DEFAULT 0,
  refresh_lock_until timestamptz,
  status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'needs_reconnect')),
  connected_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mcp_oauth_connections_tokens_when_connected CHECK (status <> 'connected' OR (encrypted_tokens IS NOT NULL AND access_token_expires_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS mcp_oauth_connections_org_idx ON public.mcp_oauth_connections (org_id);

-- A sign-in in progress. The state is stored only as a hash; a row can be used once.
CREATE TABLE IF NOT EXISTS public.mcp_oauth_sessions (
  state_hash text PRIMARY KEY CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  server_id text NOT NULL REFERENCES public.mcp_servers(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  server_url text NOT NULL,
  issuer text NOT NULL,
  authorization_endpoint text NOT NULL,
  token_endpoint text NOT NULL,
  resource text NOT NULL,
  token_auth_methods text[] NOT NULL DEFAULT '{}',
  iss_parameter_supported boolean NOT NULL DEFAULT false,
  redirect_uri text NOT NULL,
  client_id text NOT NULL,
  encrypted_client_secret text,
  encrypted_verifier text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_oauth_sessions_server_idx ON public.mcp_oauth_sessions (server_id);
CREATE INDEX IF NOT EXISTS mcp_oauth_sessions_expires_idx ON public.mcp_oauth_sessions (expires_at);

CREATE OR REPLACE FUNCTION public.mcp_servers_clear_oauth() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.server_url IS DISTINCT FROM OLD.server_url OR NEW.auth_type IS DISTINCT FROM OLD.auth_type THEN
    DELETE FROM public.mcp_oauth_connections WHERE server_id = OLD.id;
    DELETE FROM public.mcp_oauth_sessions WHERE server_id = OLD.id;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS mcp_servers_clear_oauth_trg ON public.mcp_servers;
CREATE TRIGGER mcp_servers_clear_oauth_trg AFTER UPDATE ON public.mcp_servers
  FOR EACH ROW EXECUTE FUNCTION public.mcp_servers_clear_oauth();

DROP TRIGGER IF EXISTS mcp_oauth_connections_set_updated_at ON public.mcp_oauth_connections;
CREATE TRIGGER mcp_oauth_connections_set_updated_at BEFORE UPDATE ON public.mcp_oauth_connections
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.mcp_oauth_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_oauth_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mcp_oauth_connections, public.mcp_oauth_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mcp_oauth_connections, public.mcp_oauth_sessions TO service_role;
COMMENT ON TABLE public.mcp_oauth_connections IS 'One organization-level OAuth connection per MCP server. Tokens are encrypted with the credential vault key.';
COMMENT ON TABLE public.mcp_oauth_sessions IS 'Single-use, short-lived OAuth sign-ins in progress. The state is stored hashed.';
