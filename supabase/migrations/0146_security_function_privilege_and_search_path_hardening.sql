-- Keep knowledge-base matching available only to authenticated callers and
-- trusted server-side workers. The function also enforces project membership.
REVOKE EXECUTE ON FUNCTION public.match_knowledge_base(text, extensions.vector, integer, real) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_knowledge_base(text, extensions.vector, integer, real) TO authenticated, service_role;
ALTER FUNCTION public.match_knowledge_base(text, extensions.vector, integer, real)
  SET search_path = pg_catalog, public, extensions, pg_temp;

-- Event-trigger maintenance function must never be exposed as an RPC.
-- The function is created by the hosted Supabase platform; a clean local or CI database does not have it,
-- so the revoke only runs where it exists.
DO $$
BEGIN
  IF to_regprocedure('public.rls_auto_enable()') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated, service_role';
  END IF;
END
$$;

-- Pin search_path for every function identified by the security advisor.
ALTER FUNCTION public.set_updated_at()
  SET search_path = pg_catalog, public, extensions, pg_temp;
ALTER FUNCTION public.ai_model_ids_valid(text[], integer)
  SET search_path = pg_catalog, public, extensions, pg_temp;
ALTER FUNCTION public.mcp_tool_call_requests_guard()
  SET search_path = pg_catalog, public, extensions, pg_temp;
ALTER FUNCTION public.mcp_tool_call_requests_agent_cap()
  SET search_path = pg_catalog, public, extensions, pg_temp;
ALTER FUNCTION public.mcp_tool_call_requests_reviewer_rule()
  SET search_path = pg_catalog, public, extensions, pg_temp;
ALTER FUNCTION public.mcp_servers_clear_oauth()
  SET search_path = pg_catalog, public, extensions, pg_temp;
ALTER FUNCTION public.mcp_run_requests_guard()
  SET search_path = pg_catalog, public, extensions, pg_temp;
ALTER FUNCTION public.mcp_run_requests_reviewer_rule()
  SET search_path = pg_catalog, public, extensions, pg_temp;
ALTER FUNCTION public.mcp_run_requests_caps()
  SET search_path = pg_catalog, public, extensions, pg_temp;
