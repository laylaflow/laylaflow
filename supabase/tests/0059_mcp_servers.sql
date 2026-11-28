-- Structural and security assertions for the MCP server registry.
do $$
declare
  rls_enabled boolean;
begin
  if to_regclass('public.mcp_servers') is null then
    raise exception 'mcp_servers table was not created';
  end if;
  select relrowsecurity into rls_enabled from pg_class where oid = 'public.mcp_servers'::regclass;
  if not rls_enabled then
    raise exception 'mcp_servers must have RLS enabled';
  end if;
  if has_table_privilege('authenticated', 'public.mcp_servers', 'SELECT')
     or has_table_privilege('anon', 'public.mcp_servers', 'SELECT') then
    raise exception 'Browser roles must not read mcp_servers directly (it holds encrypted credentials)';
  end if;
  if not has_table_privilege('service_role', 'public.mcp_servers', 'SELECT')
     or not has_table_privilege('service_role', 'public.mcp_servers', 'DELETE') then
    raise exception 'Service role must retain server-side access to mcp_servers';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.mcp_servers'::regclass and contype = 'u'
      and pg_get_constraintdef(oid) ilike '%org_id, key%'
  ) then
    raise exception 'Server keys must be unique within an organization';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.mcp_servers'::regclass
      and conname = 'mcp_servers_auth_consistency'
      and pg_get_constraintdef(oid) ilike '%encrypted_auth IS NOT NULL%'
  ) then
    raise exception 'Auth type and stored credential must be kept consistent by the database';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.mcp_servers'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%https://%'
  ) then
    raise exception 'Server URLs must be restricted to https';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.mcp_servers'::regclass and tgname = 'mcp_servers_set_updated_at') then
    raise exception 'updated_at trigger is missing';
  end if;
end $$;
