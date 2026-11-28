-- Structural and security assertions for MCP tool grants.
do $$
declare
  rls_enabled boolean;
  col_default text;
begin
  if to_regclass('public.mcp_server_tool_grants') is null then
    raise exception 'mcp_server_tool_grants table was not created';
  end if;
  select relrowsecurity into rls_enabled from pg_class where oid = 'public.mcp_server_tool_grants'::regclass;
  if not rls_enabled then raise exception 'mcp_server_tool_grants must have RLS enabled'; end if;
  if has_table_privilege('authenticated', 'public.mcp_server_tool_grants', 'SELECT')
     or has_table_privilege('anon', 'public.mcp_server_tool_grants', 'INSERT') then
    raise exception 'Browser roles must not access mcp_server_tool_grants directly';
  end if;
  if not has_table_privilege('service_role', 'public.mcp_server_tool_grants', 'INSERT') then
    raise exception 'Service role must keep server-side access';
  end if;
  select pg_get_expr(d.adbin, d.adrelid) into col_default
    from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
   where d.adrelid = 'public.mcp_server_tool_grants'::regclass and a.attname = 'enabled';
  if col_default is distinct from 'false' then raise exception 'enabled must default to false (default deny)'; end if;
  select pg_get_expr(d.adbin, d.adrelid) into col_default
    from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
   where d.adrelid = 'public.mcp_server_tool_grants'::regclass and a.attname = 'read_only';
  if col_default is distinct from 'false' then raise exception 'read_only must default to false'; end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.mcp_server_tool_grants'::regclass and contype = 'u'
                 and pg_get_constraintdef(oid) ilike '%server_id, tool_name%') then
    raise exception 'A tool can have only one grant per server';
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.mcp_server_tool_grants'::regclass and contype = 'f'
                 and confrelid = 'public.mcp_servers'::regclass and confdeltype = 'c') then
    raise exception 'Grants must cascade-delete with their server';
  end if;
end $$;
