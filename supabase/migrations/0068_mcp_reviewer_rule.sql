-- A person cannot approve an MCP tool call they (or their own agent run) queued, unless they are the
-- only active owner/admin in the organization. In that case the approval is allowed but permanently
-- recorded as self-approved. Rejecting your own request is always allowed (it only stops an action).
-- Enforced here so it holds for every code path, not just the API route.
ALTER TABLE public.mcp_tool_call_requests ADD COLUMN IF NOT EXISTS self_approved boolean NOT NULL DEFAULT false;
ALTER TABLE public.mcp_tool_call_requests DROP CONSTRAINT IF EXISTS mcp_tool_call_requests_self_approved_consistent;
ALTER TABLE public.mcp_tool_call_requests ADD CONSTRAINT mcp_tool_call_requests_self_approved_consistent
  CHECK (NOT self_approved OR (reviewed_by IS NOT NULL AND reviewed_by = requested_by));

CREATE OR REPLACE FUNCTION public.mcp_tool_call_requests_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.server_id IS DISTINCT FROM OLD.server_id
     OR NEW.tool_name IS DISTINCT FROM OLD.tool_name OR NEW.arguments IS DISTINCT FROM OLD.arguments
     OR NEW.arguments_sha256 IS DISTINCT FROM OLD.arguments_sha256 OR NEW.server_url IS DISTINCT FROM OLD.server_url
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.proposed_by_agent_run_id IS DISTINCT FROM OLD.proposed_by_agent_run_id THEN
    RAISE EXCEPTION 'mcp_tool_call_requests: the request content is immutable';
  END IF;
  -- Who decided, and whether it was a self-approval, is fixed by the decision and never rewritten.
  IF OLD.status <> 'pending' AND (NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by OR NEW.self_approved IS DISTINCT FROM OLD.self_approved) THEN
    RAISE EXCEPTION 'mcp_tool_call_requests: the decision record is immutable';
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

CREATE OR REPLACE FUNCTION public.mcp_tool_call_requests_reviewer_rule() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Only the approval claim (pending -> running) is restricted.
  IF OLD.status = 'pending' AND NEW.status = 'running' AND NEW.requested_by IS NOT NULL AND NEW.reviewed_by = NEW.requested_by THEN
    IF EXISTS (
      SELECT 1 FROM public.organization_members m
      WHERE m.org_id = NEW.org_id AND m.status = 'active' AND m.role IN ('owner', 'admin')
        AND m.user_id IS NOT NULL AND m.user_id <> NEW.requested_by
    ) THEN
      RAISE EXCEPTION 'mcp_reviewer_rule: another owner or admin must approve this request' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.self_approved IS NOT TRUE THEN
      RAISE EXCEPTION 'mcp_reviewer_rule: a self-approval must be recorded as self-approved' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS mcp_tool_call_requests_reviewer_rule_trg ON public.mcp_tool_call_requests;
CREATE TRIGGER mcp_tool_call_requests_reviewer_rule_trg BEFORE UPDATE ON public.mcp_tool_call_requests
  FOR EACH ROW EXECUTE FUNCTION public.mcp_tool_call_requests_reviewer_rule();

COMMENT ON COLUMN public.mcp_tool_call_requests.self_approved IS 'True when the requester approved their own request because no other active owner or admin existed. Immutable once decided.';
