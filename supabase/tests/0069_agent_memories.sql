-- Behavioural and security assertions for agent memory storage.
do $$
declare
  org text := 'org_memory_test';
  usr uuid := '00000000-0000-0000-0000-0000000000a1';
  rejected boolean;
  n integer;
begin
  insert into auth.users (id) values (usr) on conflict (id) do nothing;
  insert into public.organizations (id, name, slug) values (org, 'Memory test', org) on conflict (id) do nothing;
  insert into public.projects (id, name, org_id) values ('proj_memory_test', 'p', org) on conflict (id) do nothing;
  delete from public.agent_memories where org_id = org;

  -- Valid rows of each shape are accepted.
  insert into public.agent_memories (id, org_id, scope_kind, content, source, status) values ('m_org', org, 'org', 'org note', 'user', 'active');
  insert into public.agent_memories (id, org_id, scope_kind, project_id, content, source, status) values ('m_proj', org, 'project', 'proj_memory_test', 'project note', 'user', 'active');
  insert into public.agent_memories (id, org_id, scope_kind, user_id, content, source, status) values ('m_user', org, 'user', usr, 'user note', 'user', 'active');
  insert into public.agent_memories (id, org_id, scope_kind, content, source, status, expires_at)
    values ('m_agent_pending', org, 'org', 'agent note', 'agent', 'pending', now() + interval '90 days');

  -- 1. scope shape: a project scope without a project, and an org scope that carries a user
  rejected := false;
  begin insert into public.agent_memories (id, org_id, scope_kind, content, source, status) values ('bad1', org, 'project', 'x', 'user', 'active');
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'project scope without project_id must be rejected'; end if;
  rejected := false;
  begin insert into public.agent_memories (id, org_id, scope_kind, user_id, content, source, status) values ('bad2', org, 'org', usr, 'x', 'user', 'active');
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'org scope with a user_id must be rejected'; end if;

  -- 2. agent memory must expire, and not later than a year
  rejected := false;
  begin insert into public.agent_memories (id, org_id, scope_kind, content, source, status) values ('bad3', org, 'org', 'x', 'agent', 'pending');
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'agent memory without expiry must be rejected'; end if;
  rejected := false;
  begin insert into public.agent_memories (id, org_id, scope_kind, content, source, status, expires_at) values ('bad4', org, 'org', 'x', 'import', 'pending', now() + interval '400 days');
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'agent memory expiring after a year must be rejected'; end if;

  -- 3. poisoning defence: agent memory cannot be active without an approver
  rejected := false;
  begin insert into public.agent_memories (id, org_id, scope_kind, content, source, status, expires_at) values ('bad5', org, 'org', 'x', 'agent', 'active', now() + interval '10 days');
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'active agent memory without approval must be rejected'; end if;
  rejected := false;
  begin update public.agent_memories set status = 'active' where id = 'm_agent_pending';
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'approving without recording the approver must be rejected'; end if;
  update public.agent_memories set status = 'active', approved_by = usr, approved_at = now() where id = 'm_agent_pending';

  -- 4. text is erased exactly when deleted
  rejected := false;
  begin update public.agent_memories set content = null where id = 'm_org';
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'a live memory must keep its text'; end if;
  rejected := false;
  begin update public.agent_memories set status = 'deleted', deleted_at = now() where id = 'm_org';
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'a deleted memory must have its text erased'; end if;
  update public.agent_memories set status = 'deleted', content = null, deleted_at = now() where id = 'm_org';
  rejected := false;
  begin insert into public.agent_memories (id, org_id, scope_kind, content, source, status) values ('bad6', org, 'org', repeat('a', 2001), 'user', 'active');
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'oversized content must be rejected'; end if;

  -- 5. cascades: deleting a user erases their private memory; deleting a project erases its memory
  -- organization_members.user_id is an ON DELETE SET NULL FK to auth.users,
  -- while organization_members_status_user_consistency (0022) forbids an
  -- active row with a null user. Removing the membership first mirrors the
  -- real removal flow (remove member, then delete the account) and keeps the
  -- cascade from tripping that constraint.
  delete from public.organization_members where user_id = usr;
  delete from auth.users where id = usr;
  select count(*) into n from public.agent_memories where id = 'm_user';
  if n <> 0 then raise exception 'private memory must be erased with the user'; end if;
  delete from public.projects where id = 'proj_memory_test';
  select count(*) into n from public.agent_memories where id = 'm_proj';
  if n <> 0 then raise exception 'project memory must be erased with the project'; end if;

  -- 6. browser roles have no access; the server role keeps it; RLS is on
  if has_table_privilege('authenticated', 'public.agent_memories', 'SELECT')
     or has_table_privilege('authenticated', 'public.agent_memories', 'INSERT')
     or has_table_privilege('anon', 'public.agent_memories', 'SELECT')
     or has_table_privilege('anon', 'public.agent_memories', 'UPDATE') then
    raise exception 'Browser roles must not access agent_memories';
  end if;
  if not has_table_privilege('service_role', 'public.agent_memories', 'UPDATE') then
    raise exception 'Service role must keep server-side access to agent_memories';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.agent_memories'::regclass) then
    raise exception 'agent_memories must have RLS enabled';
  end if;

  delete from public.agent_memories where org_id = org;
  delete from public.organizations where id = org;
end $$;
