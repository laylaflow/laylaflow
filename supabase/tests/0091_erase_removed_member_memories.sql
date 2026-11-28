do $$
declare
  org text := 'org_remove_test';
  org2 text := 'org_remove_other';
  owner_id uuid := gen_random_uuid();
  member_id uuid := gen_random_uuid();
  other_id uuid := gen_random_uuid();
  r record;
  n integer;
begin
  insert into auth.users (id) values (owner_id), (member_id), (other_id) on conflict (id) do nothing;
  -- handle_new_user bootstraps a personal org and active membership for each
  -- new auth user; remove those fixture memberships before assigning the
  -- users to the organization under test (one active org per user is enforced).
  delete from public.organization_members where user_id in (owner_id, member_id, other_id);
  insert into public.organizations (id, name, slug) values (org, 'Remove test', org), (org2, 'Remove other', org2) on conflict (id) do nothing;
  delete from public.agent_memories where org_id in (org, org2);
  delete from public.organization_members where org_id in (org, org2);
  insert into public.organization_members (org_id, user_id, email, role, status) values
    (org, owner_id, 'c1@remove.test', 'owner', 'active'), (org, member_id, 'c2@remove.test', 'member', 'active'),
    (org, other_id, 'c3@remove.test', 'member', 'active');
  -- No membership row for member_id in org2: one active organization per user is enforced (idx_org_members_one_active_user),
  -- and the memory below only needs to survive the removal from org.


  insert into public.agent_memories (id, org_id, scope_kind, user_id, content, source, status) values
    ('m_private', org, 'user', member_id, 'private text', 'user', 'active'),
    ('m_other_user', org, 'user', other_id, 'someone else private', 'user', 'active'),
    ('m_org_note', org, 'org', null, 'org note by member', 'user', 'active'),
    ('m_other_org', org2, 'user', member_id, 'same person, other org', 'user', 'active');
  insert into public.agent_memories (id, org_id, scope_kind, user_id, content, source, status, created_by) values
    ('m_org_by_member', org, 'org', null, 'written for org', 'user', 'active', member_id);
  insert into public.agent_memories (id, org_id, scope_kind, user_id, content, source, status, expires_at) values
    ('m_pending', org, 'user', member_id, 'agent suggestion', 'agent', 'pending', now() + interval '30 days');
  insert into public.agent_memories (id, org_id, scope_kind, user_id, content, source, status, deleted_at) values
    ('m_gone', org, 'user', member_id, null, 'user', 'deleted', now() - interval '1 day');
  update public.agent_memories set deleted_at = now() - interval '1 day' where id = 'm_gone';

  -- A failed removal erases nothing (a plain member cannot remove people).
  begin
    perform public.remove_organization_member(org, other_id, member_id);
    raise exception 'a plain member must not remove people';
  exception when others then
    if sqlerrm not like '%not authorized%' then raise; end if;
  end;
  select count(*) into n from public.agent_memories where org_id = org and status <> 'deleted' and user_id = member_id;
  if n <> 2 then raise exception 'a refused removal must not erase notes, found % live private notes', n; end if;

  perform public.remove_organization_member(org, owner_id, member_id);

  for r in select * from public.agent_memories where id in ('m_private', 'm_pending') loop
    if r.status <> 'deleted' or r.content is not null or r.deleted_at is null or r.deleted_by is distinct from owner_id then
      raise exception 'private note % must be an erased tombstone stamped with the remover', r.id;
    end if;
  end loop;
  select * into r from public.agent_memories where id = 'm_gone';
  if r.deleted_by is not null then raise exception 'an existing tombstone must not be rewritten'; end if;
  select * into r from public.agent_memories where id = 'm_other_user';
  if r.status <> 'active' or r.content <> 'someone else private' then raise exception 'another person''s private note must be untouched'; end if;
  select * into r from public.agent_memories where id = 'm_org_by_member';
  if r.status <> 'active' or r.content is null then raise exception 'a note written for the organization belongs to it and must stay'; end if;
  select * into r from public.agent_memories where id = 'm_other_org';
  if r.status <> 'active' or r.content is null then raise exception 'the same person''s notes in another organization must stay'; end if;
  if exists (select 1 from public.organization_members where org_id = org and user_id = member_id) then raise exception 'the member must be gone'; end if;
end $$;
