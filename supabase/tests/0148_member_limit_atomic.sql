-- Member cap wrappers (migration 0148): seats are counted inside the call, suspended members hold no seat,
-- requests that add no seat are never refused, and the wrappers are service_role only.

do $$
begin
  if not has_function_privilege('service_role', 'public.create_organization_invitation_within_limit(text,uuid,text,text,integer)', 'execute')
    or not has_function_privilege('service_role', 'public.activate_existing_organization_member_within_limit(text,uuid,text,text,uuid,integer)', 'execute') then
    raise exception 'FAIL: the wrappers must be executable by service_role';
  end if;
  if has_function_privilege('anon', 'public.create_organization_invitation_within_limit(text,uuid,text,text,integer)', 'execute')
    or has_function_privilege('authenticated', 'public.create_organization_invitation_within_limit(text,uuid,text,text,integer)', 'execute')
    or has_function_privilege('anon', 'public.activate_existing_organization_member_within_limit(text,uuid,text,text,uuid,integer)', 'execute')
    or has_function_privilege('authenticated', 'public.activate_existing_organization_member_within_limit(text,uuid,text,text,uuid,integer)', 'execute') then
    raise exception 'FAIL: the wrappers must not be executable by anon or authenticated';
  end if;
end $$;

do $$
declare
  owner_id uuid := '22222222-2222-2222-2222-222222222201';
  other_id uuid := '22222222-2222-2222-2222-222222222202';
  test_org text;
  saved public.organization_members%rowtype;
  refused boolean;
begin
  insert into auth.users(id, email) values (owner_id, 'cap-owner@example.com');
  select org_id into test_org from profiles where id = owner_id;
  if test_org is null then raise exception 'FAIL: the owner must be bootstrapped'; end if;

  -- One seat is taken by the owner. A cap of 3 leaves room for two more.
  perform public.create_organization_invitation_within_limit(test_org, owner_id, 'a@example.com', 'member', 3);
  perform public.create_organization_invitation_within_limit(test_org, owner_id, 'b@example.com', 'member', 3);

  -- The third invitation would be the fourth seat.
  refused := false;
  begin
    perform public.create_organization_invitation_within_limit(test_org, owner_id, 'c@example.com', 'member', 3);
  exception when others then
    if sqlerrm = 'Member limit reached' then refused := true; else raise; end if;
  end;
  if not refused then raise exception 'FAIL: an invitation past the cap must be refused'; end if;
  if exists (select 1 from organization_members where org_id = test_org and email = 'c@example.com') then
    raise exception 'FAIL: a refused invitation must leave no row';
  end if;

  -- Re-inviting a pending address adds no seat, so it works at the cap.
  select * into saved from public.create_organization_invitation_within_limit(test_org, owner_id, 'a@example.com', 'admin', 3);
  if saved.role <> 'admin' then raise exception 'FAIL: re-inviting a pending address must work at the cap'; end if;

  -- Removing a pending invitation frees its seat for a new invitation.
  delete from organization_members where org_id = test_org and email = 'b@example.com';
  select * into saved from public.create_organization_invitation_within_limit(test_org, owner_id, 'c@example.com', 'member', 3);
  if saved.status <> 'invited' then raise exception 'FAIL: freed room must allow a new invitation'; end if;

  -- No cap means no limit.
  select * into saved from public.create_organization_invitation_within_limit(test_org, owner_id, 'd@example.com', 'member', null);
  if saved.status <> 'invited' then raise exception 'FAIL: a null cap must not limit invitations'; end if;

  -- Activating a brand new account takes a seat, so it is refused over the cap.
  insert into auth.users(id, email) values (other_id, 'cap-other@example.com');
  -- The signup trigger gave the account its own organization. Detach it so it can join test_org.
  delete from organization_members where user_id = other_id;
  update profiles set org_id = null where id = other_id;
  refused := false;
  begin
    perform public.activate_existing_organization_member_within_limit(test_org, other_id, 'cap-other@example.com', 'member', owner_id, 3);
  exception when others then
    if sqlerrm = 'Member limit reached' then refused := true; else raise; end if;
  end;
  if not refused then raise exception 'FAIL: activating a new member past the cap must be refused'; end if;

  -- Binding an address that already has a pending invitation adds no seat and works at the cap.
  select * into saved from public.activate_existing_organization_member_within_limit(test_org, other_id, 'a@example.com', 'member', owner_id, 3);
  if saved.status <> 'active' then raise exception 'FAIL: binding a pending invitation must work at the cap'; end if;
end $$;
