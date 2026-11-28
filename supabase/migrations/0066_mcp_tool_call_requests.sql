-- Approval queue for calls to remote MCP tools that an admin did not classify as read-only.
-- A request freezes the exact arguments (and their SHA-256) and the server URL at request
-- time. It can be claimed once: pending -> running is a single atomic UPDATE, so a request
-- can never run twice. If the process dies after the claim, the row stays 'running' and is
-- NOT retried (at most once). Results are never stored here, only the outcome.
CREATE TABLE IF NOT EXISTS public.mcp_tool_call_requests (
  id text PRIMARY KEY DEFAULT ('mcr-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  server_id text NOT NULL REFERENCES public.mcp_servers(id) ON DELETE CASCADE,
  tool_name text NOT NULL CHECK (tool_name ~ '^[A-Za-z0-9_.-]{1,128}$'),
  arguments jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(arguments) = 'object' AND pg_column_size(arguments) <= 65536),
  arguments_sha256 text NOT NULL CHECK (arguments_sha256 ~ '^[a-f0-9]{64}$'),
  server_url text NOT NULL CHECK (server_url ~ '^https://'),
  requested_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'rejected', 'expired')),
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  review_note text CHECK (review_note IS NULL OR char_length(review_note) <= 500),
  reviewed_at timestamptz,
  finished_at timestamptz,
  outcome_summary text CHECK (outcome_summary IS NULL OR char_length(outcome_summary) <= 500),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mcp_tool_call_requests_org_status_idx ON public.mcp_tool_call_requests (org_id, status, created_at DESC);
-- The same call cannot be queued twice while it is waiting for review.
CREATE UNIQUE INDEX IF NOT EXISTS mcp_tool_call_requests_pending_unique
  ON public.mcp_tool_call_requests (server_id, tool_name, arguments_sha256) WHERE status = 'pending';

CREATE OR REPLACE FUNCTION public.mcp_tool_call_requests_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.server_id IS DISTINCT FROM OLD.server_id
     OR NEW.tool_name IS DISTINCT FROM OLD.tool_name OR NEW.arguments IS DISTINCT FROM OLD.arguments
     OR NEW.arguments_sha256 IS DISTINCT FROM OLD.arguments_sha256 OR NEW.server_url IS DISTINCT FROM OLD.server_url
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'mcp_tool_call_requests: the request content is immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('running', 'rejected', 'expired'))
    OR (OLD.status = 'running' AND NEW.status IN ('succeeded', 'failed'))
  ) THEN
    RAISE EXCEPTION 'mcp_tool_call_requests: invalid status transition % -> %', OLD.status, NEW.status;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS mcp_tool_call_requests_guard_trg ON public.mcp_tool_call_requests;
CREATE TRIGGER mcp_tool_call_requests_guard_trg BEFORE UPDATE ON public.mcp_tool_call_requests
  FOR EACH ROW EXECUTE FUNCTION public.mcp_tool_call_requests_guard();

ALTER TABLE public.mcp_tool_call_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mcp_tool_call_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mcp_tool_call_requests TO service_role;
COMMENT ON TABLE public.mcp_tool_call_requests IS 'Reviewed, one-time calls to non read-only remote MCP tools. Content is immutable; claiming is an atomic pending -> running update.';
