-- Per-tool allowlist for calling tools on registered external MCP servers.
-- Nothing is callable by default: a tool needs an explicit row with enabled = true.
-- read_only is the ADMIN's classification (a remote server's own hint is never trusted).
-- server_url records the URL the grant was made for, so changing the server's URL
-- invalidates its grants even if cleanup fails.
CREATE TABLE IF NOT EXISTS public.mcp_server_tool_grants (
  id text PRIMARY KEY DEFAULT ('mtg-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  server_id text NOT NULL REFERENCES public.mcp_servers(id) ON DELETE CASCADE,
  tool_name text NOT NULL CHECK (tool_name ~ '^[A-Za-z0-9_.-]{1,128}$'),
  enabled boolean NOT NULL DEFAULT false,
  read_only boolean NOT NULL DEFAULT false,
  server_url text NOT NULL CHECK (server_url ~ '^https://'),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mcp_server_tool_grants_unique UNIQUE (server_id, tool_name)
);

CREATE INDEX IF NOT EXISTS mcp_server_tool_grants_org_idx ON public.mcp_server_tool_grants (org_id, server_id);

DROP TRIGGER IF EXISTS mcp_server_tool_grants_set_updated_at ON public.mcp_server_tool_grants;
CREATE TRIGGER mcp_server_tool_grants_set_updated_at BEFORE UPDATE ON public.mcp_server_tool_grants
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.mcp_server_tool_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mcp_server_tool_grants FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mcp_server_tool_grants TO service_role;
COMMENT ON TABLE public.mcp_server_tool_grants IS 'Admin-approved tools LaylaFlow may call on a registered MCP server. Default deny.';
