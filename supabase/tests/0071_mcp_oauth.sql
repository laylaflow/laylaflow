-- Structural assertions for MCP OAuth storage.
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid='public.mcp_servers'::regclass and conname='mcp_servers_auth_type_check'
                 and position('oauth' in pg_get_constraintdef(oid)) > 0) then
    raise exception 'auth_type must allow oauth';
  end if;
  if not exists (select 1 from pg_constraint where conrelid='public.mcp_servers'::regclass and conname='mcp_servers_auth_consistency'
                 and position('oauth' in pg_get_constraintdef(oid)) > 0) then
    raise exception 'oauth servers must be allowed by the auth consistency check';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid='public.mcp_servers'::regclass and tgname='mcp_servers_clear_oauth_trg' and not tgisinternal) then
    raise exception 'tokens must be cleared when a server URL or auth type changes';
  end if;
  if has_table_privilege('authenticated', 'public.mcp_oauth_connections', 'select') or has_table_privilege('anon', 'public.mcp_oauth_sessions', 'select') then
    raise exception 'OAuth tables must not be readable by clients';
  end if;
  if not exists (select 1 from pg_class where oid='public.mcp_oauth_connections'::regclass and relrowsecurity)
     or not exists (select 1 from pg_class where oid='public.mcp_oauth_sessions'::regclass and relrowsecurity) then
    raise exception 'row level security must be enabled on OAuth tables';
  end if;
  if not exists (select 1 from pg_constraint where conrelid='public.mcp_oauth_connections'::regclass and conname='mcp_oauth_connections_tokens_when_connected') then
    raise exception 'a connected row must hold tokens';
  end if;
end $$;
