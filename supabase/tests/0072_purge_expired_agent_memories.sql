do $$
declare
  org text := 'org_sweep_test';
  usr uuid := '00000000-0000-0000-0000-0000000000b1';
  n integer;
  r record;
  denied boolean;
begin
  insert into auth.users (id) values (usr) on conflict (id) do nothing;
  insert into public.organizations (id, name, slug) values (org, 'Sweep test', org) on conflict (id) do nothing;
  delete from public.agent_memories where org_id = org;

  -- Seed: expired (pending, active agent, superseded user), not yet expired, never-expiring, already deleted.
  insert into public.agent_memories (id, org_id, scope_kind, user_id, content, source, status, created_at, expires_at) values
    ('e_pending', org, 'user', usr, 'old pending', 'agent', 'pending', now() - interval '10 days', now() - interval '1 day');
  insert into public.agent_memories (id, org_id, scope_kind, user_id, content, source, status, created_at, expires_at, approved_by, approved_at) values
    ('e_active', org, 'user', usr, 'old active', 'agent', 'active', now() - interval '10 days', now() - interval '2 days', usr, now() - interval '9 days');
  insert into public.agent_memories (id, org_id, scope_kind, content, source, status, created_at, expires_at) values
    ('e_super', org, 'org', 'old superseded', 'user', 'superseded', now() - interval '10 days', now() - interval '3 days'),
    ('fresh', org, 'org', 'still valid', 'user', 'active', now(), now() + interval '30 days'),
    ('forever', org, 'org', 'no expiry', 'user', 'active', now(), null);
  insert into public.agent_memories (id, org_id, scope_kind, content, source, status, expires_at, deleted_at) values
    ('gone', org, 'org', null, 'user', 'deleted', now() - interval '5 days', now() - interval '4 days');

  -- Only the service role may call it.
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  denied := false;
  begin perform public.purge_expired_agent_memories(10);
  exception when others then denied := true; end;
  if not denied then raise exception 'a non-service role must not run the sweep'; end if;
  perform set_config('request.jwt.claim.role', 'service_role', true);

  -- A batch limit is respected (oldest expiry first).
  n := public.purge_expired_agent_memories(1);
  if n <> 1 then raise exception 'limit 1 must erase exactly one row, got %', n; end if;
  select * into r from public.agent_memories where id = 'e_super';
  if r.status <> 'deleted' then raise exception 'the oldest expiry must be erased first'; end if;

  -- The rest of the expired rows are erased; nothing else is touched.
  n := public.purge_expired_agent_memories(500);
  if n <> 2 then raise exception 'two more expired rows expected, got %', n; end if;
  for r in select * from public.agent_memories where id in ('e_pending', 'e_active', 'e_super') loop
    if r.status <> 'deleted' or r.content is not null or r.deleted_at is null then raise exception 'expired row % must be an erased tombstone', r.id; end if;
  end loop;
  select * into r from public.agent_memories where id = 'fresh';
  if r.status <> 'active' or r.content <> 'still valid' then raise exception 'unexpired memory must not be touched'; end if;
  select * into r from public.agent_memories where id = 'forever';
  if r.status <> 'active' or r.content <> 'no expiry' then raise exception 'memory with no expiry must not be touched'; end if;

  -- Idempotent: nothing left to do, and the old tombstone is not rewritten.
  n := public.purge_expired_agent_memories(500);
  if n <> 0 then raise exception 'a second sweep must do nothing, got %', n; end if;
  select * into r from public.agent_memories where id = 'gone';
  if r.deleted_at > now() - interval '3 days' then raise exception 'an existing tombstone must not be rewritten'; end if;

  -- Execute privilege: browser roles cannot, the server role can.
  if has_function_privilege('authenticated', 'public.purge_expired_agent_memories(integer)', 'EXECUTE')
     or has_function_privilege('anon', 'public.purge_expired_agent_memories(integer)', 'EXECUTE') then
    raise exception 'browser roles must not execute the sweep';
  end if;
  if not has_function_privilege('service_role', 'public.purge_expired_agent_memories(integer)', 'EXECUTE') then
    raise exception 'service_role must execute the sweep';
  end if;

  delete from public.agent_memories where org_id = org;
  delete from public.organizations where id = org;
end $$;
