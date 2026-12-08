do $$
declare
  org text := 'org_agent_settings_test';
  rejected boolean;
  s record;
begin
  insert into public.organizations (id, name, slug) values (org, 'Settings test', org) on conflict (id) do nothing;
  delete from public.ai_agent_settings where org_id = org;
  delete from public.agent_delegation_runs where org_id = org;

  -- A new settings row is OFF unless explicitly turned on.
  insert into public.ai_agent_settings (org_id) values (org);
  select * into s from public.ai_agent_settings where org_id = org;
  if s.memory_enabled or s.delegation_enabled then raise exception 'features must default to off'; end if;
  update public.ai_agent_settings set memory_enabled = true where org_id = org;
  select * into s from public.ai_agent_settings where org_id = org;
  if not s.memory_enabled or s.delegation_enabled then raise exception 'switches must be independent'; end if;

  -- Provenance rows: valid, then each invalid shape is refused by the database.
  insert into public.agent_delegation_runs (child_run_id, org_id, parent_run_id, depth, tool_names) values ('c1', org, 'p1', 1, array['read_x']);
  update public.agent_delegation_runs set status = 'completed', finished_at = now(), total_tokens = 10, tool_calls = 1 where child_run_id = 'c1';

  rejected := false;
  begin insert into public.agent_delegation_runs (child_run_id, org_id, parent_run_id, depth) values ('c2', org, 'p1', 0);
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'depth 0 must be rejected (root runs are not delegations)'; end if;
  rejected := false;
  begin insert into public.agent_delegation_runs (child_run_id, org_id, parent_run_id, depth) values ('c3', org, 'p1', 3);
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'depth beyond the limit must be rejected'; end if;
  rejected := false;
  begin insert into public.agent_delegation_runs (child_run_id, org_id, parent_run_id, depth, status, finished_at) values ('c4', org, 'p1', 1, 'bogus', now());
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'unknown status must be rejected'; end if;
  rejected := false;
  begin update public.agent_delegation_runs set status = 'failed' where child_run_id = 'c1' and false; update public.agent_delegation_runs set finished_at = null where child_run_id = 'c1';
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'a finished run must keep its finish time'; end if;
  rejected := false;
  begin insert into public.agent_delegation_runs (child_run_id, org_id, parent_run_id, depth, tool_names) values ('c5', org, 'p1', 1, (select array_agg('t' || i) from generate_series(1, 21) i));
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'more than 20 tool names must be rejected'; end if;

  -- Privileges: server only; RLS on.
  if has_table_privilege('authenticated', 'public.ai_agent_settings', 'SELECT') or has_table_privilege('anon', 'public.ai_agent_settings', 'UPDATE')
     or has_table_privilege('authenticated', 'public.agent_delegation_runs', 'SELECT') or has_table_privilege('anon', 'public.agent_delegation_runs', 'INSERT') then
    raise exception 'Browser roles must not access agent settings or delegation runs';
  end if;
  if not has_table_privilege('service_role', 'public.ai_agent_settings', 'UPDATE') or not has_table_privilege('service_role', 'public.agent_delegation_runs', 'INSERT') then
    raise exception 'Service role must keep server-side access';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.ai_agent_settings'::regclass)
     or not (select relrowsecurity from pg_class where oid = 'public.agent_delegation_runs'::regclass) then
    raise exception 'RLS must be enabled';
  end if;

  delete from public.organizations where id = org;
  select count(*) = 0 as gone into s from public.agent_delegation_runs where org_id = org;
  if not s.gone then raise exception 'delegation runs must be erased with the organization'; end if;
end $$;
