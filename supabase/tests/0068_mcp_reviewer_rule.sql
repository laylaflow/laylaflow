-- Structural assertions for the MCP reviewer rule (a requester cannot approve their own request
-- while another active owner/admin exists).
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema='public' and table_name='mcp_tool_call_requests'
                 and column_name='self_approved' and column_default='false' and is_nullable='NO') then
    raise exception 'self_approved must exist, be NOT NULL and default to false';
  end if;
  if not exists (select 1 from pg_constraint where conrelid='public.mcp_tool_call_requests'::regclass
                 and conname='mcp_tool_call_requests_self_approved_consistent' and contype='c') then
    raise exception 'self_approved must only be possible when the reviewer is the requester';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid='public.mcp_tool_call_requests'::regclass and tgname='mcp_tool_call_requests_reviewer_rule_trg' and not tgisinternal) then
    raise exception 'The reviewer rule trigger is missing';
  end if;
  if position('another owner or admin must approve' in pg_get_functiondef('public.mcp_tool_call_requests_reviewer_rule()'::regprocedure)) = 0 then
    raise exception 'The reviewer rule must refuse self-approval while another reviewer exists';
  end if;
  if position('the decision record is immutable' in pg_get_functiondef('public.mcp_tool_call_requests_guard()'::regprocedure)) = 0 then
    raise exception 'The decision record must be immutable once decided';
  end if;
end $$;
