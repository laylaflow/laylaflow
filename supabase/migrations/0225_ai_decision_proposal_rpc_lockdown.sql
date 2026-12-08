-- 0225_ai_decision_proposal_rpc_lockdown.sql
-- These SECURITY DEFINER RPCs are trusted server-only operations. Remove
-- PostgreSQL's default PUBLIC execute grant and all browser-role execution.
revoke all on function public.create_ai_decision_proposal(
  text, text, text, text, text, text, text, text, jsonb,
  integer, integer, integer, bigint, uuid
) from public, anon, authenticated;
grant execute on function public.create_ai_decision_proposal(
  text, text, text, text, text, text, text, text, jsonb,
  integer, integer, integer, bigint, uuid
) to service_role;

revoke all on function public.apply_ai_decision_proposal(
  text, text, uuid
) from public, anon, authenticated;
grant execute on function public.apply_ai_decision_proposal(
  text, text, uuid
) to service_role;
