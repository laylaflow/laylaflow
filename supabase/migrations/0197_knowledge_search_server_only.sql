-- Knowledge-base search is only ever called by the server (service role, via
-- rag-service). Browsers and signed-in users have no reason to call these
-- functions directly over /rest/v1/rpc, so remove that door entirely.
-- is_org_member is deliberately left alone: RLS policies need signed-in users
-- to be able to evaluate it.
revoke all on function public.match_knowledge_base(text, extensions.vector, integer, real) from public, anon, authenticated;
revoke all on function public.match_knowledge_base_by_tags(text, extensions.vector, integer, real, text[]) from public, anon, authenticated;
grant execute on function public.match_knowledge_base(text, extensions.vector, integer, real) to service_role;
grant execute on function public.match_knowledge_base_by_tags(text, extensions.vector, integer, real, text[]) to service_role;
