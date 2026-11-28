-- Retention sweep for agent memory (Phase 3.4). Expired memory is already never
-- retrieved; this erases its TEXT so it does not linger in the database. The
-- row stays as a tombstone (id, scope, who and when) like a deleted memory.
-- Safe to run from several workers at once (SKIP LOCKED) and in small batches.

create or replace function public.purge_expired_agent_memories(p_limit integer default 500)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  affected integer := 0;
  now_at timestamptz := now();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;

  with due as (
    select id from public.agent_memories
    where expires_at is not null and expires_at <= now_at and status in ('pending', 'active', 'superseded')
    order by expires_at asc
    limit greatest(1, least(coalesce(p_limit, 500), 5000))
    for update skip locked
  )
  update public.agent_memories m
  set status = 'deleted', content = null, deleted_at = now_at, deleted_by = null
  from due
  where m.id = due.id;

  get diagnostics affected = row_count;
  return affected;
end;
$$;

revoke all on function public.purge_expired_agent_memories(integer) from public, anon, authenticated;
grant execute on function public.purge_expired_agent_memories(integer) to service_role;
comment on function public.purge_expired_agent_memories(integer) is 'Erases the text of expired agent memory, leaving a tombstone. service_role only.';
