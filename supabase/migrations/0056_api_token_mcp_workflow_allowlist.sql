-- Per-token allowlist of workflows that an MCP client may run through
-- the run_workflow tool. The default is empty, which means a token can run
-- nothing until an owner or admin explicitly lists workflows at issuance.
-- Table-level RLS lockdown and grants from 0038 already cover the new column.
ALTER TABLE public.api_tokens
  ADD COLUMN IF NOT EXISTS mcp_allowed_workflow_ids text[] NOT NULL DEFAULT '{}'::text[];

ALTER TABLE public.api_tokens
  DROP CONSTRAINT IF EXISTS api_tokens_mcp_allowed_workflow_ids_limit;
ALTER TABLE public.api_tokens
  ADD CONSTRAINT api_tokens_mcp_allowed_workflow_ids_limit
  CHECK (cardinality(mcp_allowed_workflow_ids) <= 50);

COMMENT ON COLUMN public.api_tokens.mcp_allowed_workflow_ids IS
  'Workflow ids the MCP run_workflow tool may start for this token. Empty means none.';
