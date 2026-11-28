-- Lets an AI agent PROPOSE (never run) a call to a data-changing MCP tool.
-- 1. A grant needs a separate, default-off admin switch (agent_may_propose). It can only be on for
--    tools classified as NOT read-only; read-only tools already work for agents without it.
-- 2. A request records the agent run that proposed it, so reviewers can tell it came from an agent.
-- 3. The database itself caps pending agent proposals (10 per organization, 3 per run), serialised
--    per organization, so a looping agent cannot flood the review queue even under concurrency.
ALTER TABLE public.mcp_server_tool_grants ADD COLUMN IF NOT EXISTS agent_may_propose boolean NOT NULL DEFAULT false;
ALTER TABLE public.mcp_server_tool_grants DROP CONSTRAINT IF EXISTS mcp_server_tool_grants_agent_propose_not_read_only;
ALTER TABLE public.mcp_server_tool_grants ADD CONSTRAINT mcp_server_tool_grants_agent_propose_not_read_only
  CHECK (NOT (agent_may_propose AND read_only));

ALTER TABLE public.mcp_tool_call_requests ADD COLUMN IF NOT EXISTS proposed_by_agent_run_id text
  CHECK (proposed_by_agent_run_id IS NULL OR proposed_by_agent_run_id ~ '^[A-Za-z0-9_-]{1,100}$');
CREATE INDEX IF NOT EXISTS mcp_tool_call_requests_agent_run_idx ON public.mcp_tool_call_requests (org_id, proposed_by_agent_run_id)
  WHERE proposed_by_agent_run_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.mcp_tool_call_requests_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.server_id IS DISTINCT FROM OLD.server_id
     OR NEW.tool_name IS DISTINCT FROM OLD.tool_name OR NEW.arguments IS DISTINCT FROM OLD.arguments
     OR NEW.arguments_sha256 IS DISTINCT FROM OLD.arguments_sha256 OR NEW.server_url IS DISTINCT FROM OLD.server_url
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.proposed_by_agent_run_id IS DISTINCT FROM OLD.proposed_by_agent_run_id THEN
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

CREATE OR REPLACE FUNCTION public.mcp_tool_call_requests_agent_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE org_pending integer; run_pending integer;
BEGIN
  IF NEW.proposed_by_agent_run_id IS NULL THEN RETURN NEW; END IF;
  -- Serialise agent proposals per organization so concurrent inserts cannot overshoot the caps.
  PERFORM pg_advisory_xact_lock(hashtext('mcp_agent_proposals:' || NEW.org_id));
  SELECT count(*) INTO org_pending FROM public.mcp_tool_call_requests
    WHERE org_id = NEW.org_id AND proposed_by_agent_run_id IS NOT NULL AND status = 'pending' AND expires_at > now();
  IF org_pending >= 10 THEN RAISE EXCEPTION 'mcp_agent_proposals: too many agent proposals are waiting for review' USING ERRCODE = 'P0001'; END IF;
  SELECT count(*) INTO run_pending FROM public.mcp_tool_call_requests
    WHERE org_id = NEW.org_id AND proposed_by_agent_run_id = NEW.proposed_by_agent_run_id;
  IF run_pending >= 3 THEN RAISE EXCEPTION 'mcp_agent_proposals: this agent run already made the maximum number of proposals' USING ERRCODE = 'P0001'; END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS mcp_tool_call_requests_agent_cap_trg ON public.mcp_tool_call_requests;
CREATE TRIGGER mcp_tool_call_requests_agent_cap_trg BEFORE INSERT ON public.mcp_tool_call_requests
  FOR EACH ROW EXECUTE FUNCTION public.mcp_tool_call_requests_agent_cap();

COMMENT ON COLUMN public.mcp_server_tool_grants.agent_may_propose IS 'Admin opt-in: an AI agent may queue calls to this non read-only tool for human review. Never lets an agent run it.';
COMMENT ON COLUMN public.mcp_tool_call_requests.proposed_by_agent_run_id IS 'Set when an AI agent run proposed this call. Immutable; capped per organization and per run by trigger.';
