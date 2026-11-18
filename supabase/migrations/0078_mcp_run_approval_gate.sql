-- Approval gate for workflows started through FlowPilot's own MCP endpoint (run_workflow).
-- A token with mcp_runs_need_approval holds each run as a request until an owner or admin approves it.
-- Existing tokens default to false, so they keep today's behavior. The API sets true for new tokens.
ALTER TABLE public.api_tokens ADD COLUMN IF NOT EXISTS mcp_runs_need_approval boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.api_tokens.mcp_runs_need_approval IS 'When true, run_workflow over MCP queues a request for owner/admin approval instead of starting the run.';

CREATE TABLE IF NOT EXISTS public.mcp_run_requests (
  id text PRIMARY KEY DEFAULT ('mrr-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  api_token_id uuid NOT NULL REFERENCES public.api_tokens(id) ON DELETE CASCADE,
  workflow_id text NOT NULL,
  project_id text NOT NULL,
  trigger_data jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(trigger_data) = 'object' AND pg_column_size(trigger_data) <= 262144),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  -- Caller's key as sent. The execution uses 'mcp:<tokenId>:<key>', so retries converge on one run.
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 128),
  requested_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'starting', 'started', 'failed', 'rejected', 'expired')),
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  self_approved boolean NOT NULL DEFAULT false,
  review_note text CHECK (review_note IS NULL OR char_length(review_note) <= 500),
  reviewed_at timestamptz,
  execution_id text,
  error text CHECK (error IS NULL OR char_length(error) <= 500),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mcp_run_requests_self_approved_consistent CHECK (NOT self_approved OR (reviewed_by IS NOT NULL AND reviewed_by = requested_by))
);

CREATE INDEX IF NOT EXISTS mcp_run_requests_org_status_idx ON public.mcp_run_requests (org_id, status, created_at DESC);
-- One request per token and key: a retry returns the same request.
CREATE UNIQUE INDEX IF NOT EXISTS mcp_run_requests_token_key_unique ON public.mcp_run_requests (api_token_id, idempotency_key);

CREATE OR REPLACE FUNCTION public.mcp_run_requests_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.api_token_id IS DISTINCT FROM OLD.api_token_id
     OR NEW.workflow_id IS DISTINCT FROM OLD.workflow_id OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.trigger_data IS DISTINCT FROM OLD.trigger_data OR NEW.request_sha256 IS DISTINCT FROM OLD.request_sha256
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'mcp_run_requests: the request content is immutable';
  END IF;
  IF OLD.status <> 'pending' AND (NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by OR NEW.self_approved IS DISTINCT FROM OLD.self_approved) THEN
    RAISE EXCEPTION 'mcp_run_requests: the decision record is immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('starting', 'rejected', 'expired'))
    OR (OLD.status = 'starting' AND NEW.status IN ('started', 'failed'))
  ) THEN
    RAISE EXCEPTION 'mcp_run_requests: invalid status transition % -> %', OLD.status, NEW.status;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS mcp_run_requests_guard_trg ON public.mcp_run_requests;
CREATE TRIGGER mcp_run_requests_guard_trg BEFORE UPDATE ON public.mcp_run_requests
  FOR EACH ROW EXECUTE FUNCTION public.mcp_run_requests_guard();

-- Reviewer rule, same as 0068: the token's creator cannot approve unless no other active owner/admin exists.
CREATE OR REPLACE FUNCTION public.mcp_run_requests_reviewer_rule() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'pending' AND NEW.status = 'starting' AND NEW.requested_by IS NOT NULL AND NEW.reviewed_by = NEW.requested_by THEN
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

DROP TRIGGER IF EXISTS mcp_run_requests_reviewer_rule_trg ON public.mcp_run_requests;
CREATE TRIGGER mcp_run_requests_reviewer_rule_trg BEFORE UPDATE ON public.mcp_run_requests
  FOR EACH ROW EXECUTE FUNCTION public.mcp_run_requests_reviewer_rule();

-- Caps on waiting requests, so a leaked token cannot flood the inbox: 20 per token, 100 per organization.
CREATE OR REPLACE FUNCTION public.mcp_run_requests_caps() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'pending' THEN
    IF (SELECT count(*) FROM public.mcp_run_requests WHERE api_token_id = NEW.api_token_id AND status = 'pending' AND expires_at > now()) >= 20 THEN
      RAISE EXCEPTION 'mcp_run_requests_cap: too many pending requests for this token' USING ERRCODE = 'P0001';
    END IF;
    IF (SELECT count(*) FROM public.mcp_run_requests WHERE org_id = NEW.org_id AND status = 'pending' AND expires_at > now()) >= 100 THEN
      RAISE EXCEPTION 'mcp_run_requests_cap: too many pending requests for this organization' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS mcp_run_requests_caps_trg ON public.mcp_run_requests;
CREATE TRIGGER mcp_run_requests_caps_trg BEFORE INSERT ON public.mcp_run_requests
  FOR EACH ROW EXECUTE FUNCTION public.mcp_run_requests_caps();

ALTER TABLE public.mcp_run_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mcp_run_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mcp_run_requests TO service_role;
COMMENT ON TABLE public.mcp_run_requests IS 'Workflow runs requested over MCP by a token that needs approval. Content is immutable; claiming is an atomic pending -> starting update.';
