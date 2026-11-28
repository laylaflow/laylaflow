-- Structural and security assertions for MCP tool call requests.
do $$
declare rls_enabled boolean;
begin
  if to_regclass('public.mcp_tool_call_requests') is null then raise exception 'mcp_tool_call_requests table was not created'; end if;
  select relrowsecurity into rls_enabled from pg_class where oid = 'public.mcp_tool_call_requests'::regclass;
  if not rls_enabled then raise exception 'mcp_tool_call_requests must have RLS enabled'; end if;
  if has_table_privilege('authenticated', 'public.mcp_tool_call_requests', 'SELECT')
     or has_table_privilege('anon', 'public.mcp_tool_call_requests', 'INSERT') then
    raise exception 'Browser roles must not access mcp_tool_call_requests directly';
  end if;
  if not has_table_privilege('service_role', 'public.mcp_tool_call_requests', 'UPDATE') then raise exception 'Service role must keep server-side access'; end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.mcp_tool_call_requests'::regclass and tgname = 'mcp_tool_call_requests_guard_trg' and not tgisinternal) then
    raise exception 'Immutability and status-transition guard trigger is missing';
  end if;
  if not exists (select 1 from pg_indexes where schemaname = 'public' and tablename = 'mcp_tool_call_requests'
                 and indexname = 'mcp_tool_call_requests_pending_unique' and indexdef ilike '%WHERE%pending%') then
    raise exception 'Duplicate pending requests must be prevented by a partial unique index';
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.mcp_tool_call_requests'::regclass and contype = 'f'
                 and confrelid = 'public.mcp_servers'::regclass and confdeltype = 'c') then
    raise exception 'Requests must cascade-delete with their server';
  end if;
end $$;
