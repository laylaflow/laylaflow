-- Structural and security assertions for the MCP workflow allowlist column.
do $$
declare
  col record;
begin
  select data_type, is_nullable, column_default into col
  from information_schema.columns
  where table_schema = 'public' and table_name = 'api_tokens' and column_name = 'mcp_allowed_workflow_ids';
  if col.data_type is null then
    raise exception 'api_tokens.mcp_allowed_workflow_ids was not created';
  end if;
  if col.data_type <> 'ARRAY' or col.is_nullable <> 'NO' then
    raise exception 'mcp_allowed_workflow_ids must be a NOT NULL array';
  end if;
  if col.column_default is null or col.column_default not like '%''{}''%' then
    raise exception 'mcp_allowed_workflow_ids must default to an empty array so new tokens can run nothing';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.api_tokens'::regclass
      and conname = 'api_tokens_mcp_allowed_workflow_ids_limit'
      and pg_get_constraintdef(oid) ilike '%cardinality%50%'
  ) then
    raise exception 'The allowlist must be capped at 50 workflows';
  end if;
  if has_table_privilege('authenticated', 'public.api_tokens', 'SELECT')
     or has_table_privilege('anon', 'public.api_tokens', 'SELECT') then
    raise exception 'Browser roles must not read api_tokens directly';
  end if;
  if not has_table_privilege('service_role', 'public.api_tokens', 'UPDATE') then
    raise exception 'Service role must retain server-side access to api_tokens';
  end if;
end $$;
