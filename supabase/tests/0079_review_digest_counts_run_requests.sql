-- Structural assertions: the digest function must count held MCP runs and stay service_role only and atomic.
do $$
declare def text := lower(pg_get_functiondef('public.claim_review_digests(interval,integer)'::regprocedure));
begin
  if position('mcp_run_requests' in def) = 0 then raise exception 'claim_review_digests must count mcp_run_requests'; end if;
  if position('on conflict' in def) = 0 then raise exception 'claiming must stay an atomic upsert'; end if;
  if has_function_privilege('authenticated', 'public.claim_review_digests(interval,integer)', 'execute')
     or has_function_privilege('anon', 'public.claim_review_digests(interval,integer)', 'execute') then
    raise exception 'claim_review_digests must be service_role only';
  end if;
end $$;
