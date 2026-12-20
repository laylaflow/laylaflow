-- Regression test for 0253_laypilot_conversations.sql.
-- Run against a disposable database after every migration has been applied.

do $$
declare
  org_a text := 'org_laypilot_a';
  org_b text := 'org_laypilot_b';
  user_1 uuid := gen_random_uuid();
  user_2 uuid := gen_random_uuid();
  conv_a1 uuid := gen_random_uuid();
  conv_b1 uuid := gen_random_uuid();
  conv_a2 uuid := gen_random_uuid();
  n integer;
  c record;
begin
  insert into auth.users (id) values (user_1), (user_2) on conflict (id) do nothing;
  -- handle_new_user bootstraps a personal org and membership for each new user; remove those fixtures
  -- before placing the users in the organizations under test.
  delete from public.organization_members where user_id in (user_1, user_2);
  insert into public.organizations (id, name, slug) values (org_a, 'LayPilot A', org_a), (org_b, 'LayPilot B', org_b) on conflict (id) do nothing;
  delete from public.laypilot_conversations where org_id in (org_a, org_b);
  delete from public.projects where id = 'proj_laypilot_a';
  insert into public.projects (id, name, org_id) values ('proj_laypilot_a', 'Project A', org_a);
  insert into public.organization_members (org_id, user_id, email, role, status) values
    (org_a, user_1, 'lp1@laypilot.test', 'member', 'active'),
    (org_a, user_2, 'lp2@laypilot.test', 'member', 'active');

  -- Valid rows.
  insert into public.laypilot_conversations (id, org_id, user_id, project_id, title, message_count)
    values (conv_a1, org_a, user_1, 'proj_laypilot_a', 'What failed today?', 2),
           (conv_a2, org_a, user_2, null, 'Other person', 0),
           (conv_b1, org_b, user_1, null, 'Same person, other org', 0);
  insert into public.laypilot_messages (conversation_id, seq, role, content, proposals) values
    (conv_a1, 1, 'user', 'What failed today?', null),
    (conv_a1, 2, 'assistant', 'Two runs failed.', '[{"kind":"run_workflow","title":"Run Daily report"}]'::jsonb);

  -- Title bounds.
  begin
    insert into public.laypilot_conversations (org_id, user_id, title) values (org_a, user_1, '');
    raise exception 'an empty title must be rejected';
  exception when check_violation then null; end;
  begin
    insert into public.laypilot_conversations (org_id, user_id, title) values (org_a, user_1, repeat('x', 121));
    raise exception 'a title over 120 characters must be rejected';
  exception when check_violation then null; end;
  begin
    insert into public.laypilot_conversations (org_id, user_id, title, message_count) values (org_a, user_1, 'Too big', 201);
    raise exception 'more than 200 messages must be rejected';
  exception when check_violation then null; end;

  -- Message rules: unique seq, role, content and proposal shape.
  begin
    insert into public.laypilot_messages (conversation_id, seq, role, content) values (conv_a1, 2, 'user', 'duplicate seq');
    raise exception 'a duplicate seq in one conversation must be rejected';
  exception when unique_violation then null; end;
  begin
    insert into public.laypilot_messages (conversation_id, seq, role, content) values (conv_a1, 3, 'system', 'bad role');
    raise exception 'a role other than user or assistant must be rejected';
  exception when check_violation then null; end;
  begin
    insert into public.laypilot_messages (conversation_id, seq, role, content) values (conv_a1, 3, 'user', '');
    raise exception 'empty content must be rejected';
  exception when check_violation then null; end;
  begin
    insert into public.laypilot_messages (conversation_id, seq, role, content) values (conv_a1, 3, 'user', repeat('x', 8001));
    raise exception 'content over 8000 characters must be rejected';
  exception when check_violation then null; end;
  begin
    insert into public.laypilot_messages (conversation_id, seq, role, content, proposals) values (conv_a1, 3, 'assistant', 'x', '{"kind":"run"}'::jsonb);
    raise exception 'proposals must be an array';
  exception when check_violation then null; end;
  begin
    insert into public.laypilot_messages (conversation_id, seq, role, content, proposals)
      values (conv_a1, 3, 'assistant', 'x', '[{},{},{},{},{},{}]'::jsonb);
    raise exception 'more than five proposal summaries must be rejected';
  exception when check_violation then null; end;
  begin
    insert into public.laypilot_messages (conversation_id, seq, role, content, proposals)
      values (conv_a1, 3, 'assistant', 'x', jsonb_build_array(jsonb_build_object('title', repeat('x', 5000))));
    raise exception 'oversized proposal summaries must be rejected';
  exception when check_violation then null; end;
  begin
    insert into public.laypilot_messages (conversation_id, seq, role, content) values (gen_random_uuid(), 1, 'user', 'orphan');
    raise exception 'a message needs a real conversation';
  exception when foreign_key_violation then null; end;

  -- Deleting a project keeps the conversation and clears its project.
  delete from public.projects where id = 'proj_laypilot_a';
  select * into c from public.laypilot_conversations where id = conv_a1;
  if c.id is null or c.project_id is not null then
    raise exception 'deleting a project must keep the conversation and clear project_id';
  end if;

  -- Deleting a conversation deletes its messages.
  insert into public.laypilot_conversations (id, org_id, user_id, title) values ('00000000-0000-0000-0000-0000000000a1', org_a, user_2, 'Temp');
  insert into public.laypilot_messages (conversation_id, seq, role, content) values ('00000000-0000-0000-0000-0000000000a1', 1, 'user', 'temp');
  delete from public.laypilot_conversations where id = '00000000-0000-0000-0000-0000000000a1';
  select count(*) into n from public.laypilot_messages where conversation_id = '00000000-0000-0000-0000-0000000000a1';
  if n <> 0 then raise exception 'messages must be deleted with their conversation, found %', n; end if;

  -- Removing a member erases that person's conversations in THAT organization only.
  delete from public.organization_members where org_id = org_a and user_id = user_1;
  select count(*) into n from public.laypilot_conversations where id = conv_a1;
  if n <> 0 then raise exception 'the removed member''s conversation in the organization must be erased'; end if;
  select count(*) into n from public.laypilot_messages where conversation_id = conv_a1;
  if n <> 0 then raise exception 'the removed member''s messages must be erased with the conversation, found %', n; end if;
  select count(*) into n from public.laypilot_conversations where id = conv_b1;
  if n <> 1 then raise exception 'the same person''s conversation in another organization must survive'; end if;
  select count(*) into n from public.laypilot_conversations where id = conv_a2;
  if n <> 1 then raise exception 'another member''s conversation must survive'; end if;

  -- Only the service role can reach the tables; row level security is on.
  if has_table_privilege('anon', 'public.laypilot_conversations', 'select')
     or has_table_privilege('authenticated', 'public.laypilot_conversations', 'select')
     or has_table_privilege('authenticated', 'public.laypilot_conversations', 'insert')
     or has_table_privilege('anon', 'public.laypilot_messages', 'select')
     or has_table_privilege('authenticated', 'public.laypilot_messages', 'select')
     or has_table_privilege('authenticated', 'public.laypilot_messages', 'insert') then
    raise exception 'anon and authenticated must have no access to LayPilot conversations';
  end if;
  if not has_table_privilege('service_role', 'public.laypilot_conversations', 'select,insert,update,delete')
     or not has_table_privilege('service_role', 'public.laypilot_messages', 'select,insert,update,delete') then
    raise exception 'service_role must have full access to LayPilot conversations';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.laypilot_conversations'::regclass)
     or not (select relrowsecurity from pg_class where oid = 'public.laypilot_messages'::regclass) then
    raise exception 'row level security must be enabled on both LayPilot tables';
  end if;
  if has_function_privilege('authenticated', 'public.laypilot_erase_removed_member()', 'execute')
     or has_function_privilege('anon', 'public.laypilot_erase_removed_member()', 'execute') then
    raise exception 'the erase trigger function must not be callable by anon or authenticated';
  end if;

  -- Clean up fixtures.
  delete from public.laypilot_conversations where org_id in (org_a, org_b);
  delete from public.organization_members where org_id in (org_a, org_b);
end;
$$;
