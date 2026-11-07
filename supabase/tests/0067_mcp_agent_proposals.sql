-- Structural assertions for agent proposals of data-changing MCP tools.
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema='public' and table_name='mcp_server_tool_grants'
                 and column_name='agent_may_propose' and column_default='false' and is_nullable='NO') then
    raise exception 'agent_may_propose must exist, be NOT NULL and default to false';
  end if;
  if not exists (select 1 from pg_constraint where conrelid='public.mcp_server_tool_grants'::regclass
                 and conname='mcp_server_tool_grants_agent_propose_not_read_only' and contype='c') then
    raise exception 'agent_may_propose must be impossible together with read_only';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema='public' and table_name='mcp_tool_call_requests' and column_name='proposed_by_agent_run_id') then
    raise exception 'proposed_by_agent_run_id is missing';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid='public.mcp_tool_call_requests'::regclass and tgname='mcp_tool_call_requests_agent_cap_trg' and not tgisinternal) then
    raise exception 'Agent proposal cap trigger is missing';
  end if;
  if position('proposed_by_agent_run_id IS DISTINCT FROM OLD.proposed_by_agent_run_id' in pg_get_functiondef('public.mcp_tool_call_requests_guard()'::regprocedure)) = 0 then
    raise exception 'The guard must keep proposed_by_agent_run_id immutable';
  end if;
  if position('pg_advisory_xact_lock' in pg_get_functiondef('public.mcp_tool_call_requests_agent_cap()'::regprocedure)) = 0 then
    raise exception 'The cap must be serialised per organization';
  end if;
end $$;
