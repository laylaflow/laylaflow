-- Structural assertions for the MCP run approval gate.
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema='public' and table_name='api_tokens' and column_name='mcp_runs_need_approval' and column_default = 'false') then
    raise exception 'api_tokens.mcp_runs_need_approval must exist and default to false';
  end if;
  if not exists (select 1 from pg_class where oid = 'public.mcp_run_requests'::regclass and relrowsecurity) then
    raise exception 'mcp_run_requests must have row level security enabled';
  end if;
  if has_table_privilege('authenticated', 'public.mcp_run_requests', 'select') or has_table_privilege('anon', 'public.mcp_run_requests', 'select') then
    raise exception 'mcp_run_requests must be service_role only';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.mcp_run_requests'::regclass and tgname = 'mcp_run_requests_reviewer_rule_trg') then
    raise exception 'the reviewer rule trigger is missing';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.mcp_run_requests'::regclass and tgname = 'mcp_run_requests_guard_trg') then
    raise exception 'the guard trigger is missing';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.mcp_run_requests'::regclass and tgname = 'mcp_run_requests_caps_trg') then
    raise exception 'the pending caps trigger is missing';
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.mcp_run_requests'::regclass and conname = 'mcp_run_requests_self_approved_consistent') then
    raise exception 'the self-approval consistency check is missing';
  end if;
  if not exists (select 1 from pg_indexes where schemaname='public' and indexname='mcp_run_requests_token_key_unique') then
    raise exception 'the per token idempotency index is missing';
  end if;
end $$;
