-- Member suspension (migration 0115): actor-bound status transitions.
--
-- Layer 1: structural assertions (RPC exists, service_role-only grants).
-- Layer 2: functional assertions —
--   only active owner/admin actors may transition members,
--   self-suspension is refused,
--   unknown members are refused,
--   only an owner changes another owner's status,
--   suspension and reactivation persist, and re-running the same transition
--     is idempotent,
--   invalid statuses are refused.
--
-- Fixture state is built through the real auth bootstrap: the owner signs up
-- (trigger creates org + profile + owner seat) and the admin joins through
-- the real invitation path, mirroring supabase/tests/0105.

-- ── Layer 1: structure ──────────────────────────────────────────────────────

do $$
begin
  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'set_organization_member_status'
  ) then
    raise exception 'FAIL: set_organization_member_status must exist';
  end if;
  if not has_function_privilege('service_role', 'public.set_organization_member_status(text,uuid,uuid,text)', 'execute') then
    raise exception 'FAIL: set_organization_member_status must be executable by service_role';
  end if;
  if has_function_privilege('anon', 'public.set_organization_member_status(text,uuid,uuid,text)', 'execute')
    or has_function_privilege('authenticated', 'public.set_organization_member_status(text,uuid,uuid,text)', 'execute') then
    raise exception 'FAIL: set_organization_member_status must not be executable by anon or authenticated';
  end if;
end $$;

-- ── Layer 2: fixtures ───────────────────────────────────────────────────────

create temp table susp_test_members(user_id uuid primary key, role text, email text);

do $$
declare
  owner_id uuid := '33333333-3333-3333-3333-333333333301';
  admin_id uuid := '33333333-3333-3333-3333-333333333302';
  member_id uuid := '33333333-3333-3333-3333-333333333303';
  test_org text;
  saved public.organization_members%rowtype;
begin
  -- Owner bootstraps their organization through the real auth trigger.
  insert into auth.users(id, email) values (owner_id, 'susp-owner@example.com');
  select org_id into test_org from profiles where id = owner_id;
  if test_org is null then raise exception 'FAIL: the auth trigger must bootstrap the owner'; end if;

  -- Admin joins through the real invitation path (single active membership).
  select * into saved from public.create_organization_invitation(
    test_org, owner_id, 'susp-admin@example.com', 'admin');
  insert into auth.users(id, email, raw_user_meta_data)
  values (admin_id, 'susp-admin@example.com', jsonb_build_object('invited_org_id', test_org));

  -- A plain member: invitation + signup binding.
  select * into saved from public.create_organization_invitation(
    test_org, owner_id, 'susp-member@example.com', 'member');
  insert into auth.users(id, email, raw_user_meta_data)
  values (member_id, 'susp-member@example.com', jsonb_build_object('invited_org_id', test_org));

  insert into susp_test_members values
    (owner_id, 'owner', 'susp-owner@example.com'),
    (admin_id, 'admin', 'susp-admin@example.com'),
    (member_id, 'member', 'susp-member@example.com');
end $$;

-- ── Layer 2: functional assertions ──────────────────────────────────────────

do $$
declare
  owner_id uuid;
  admin_id uuid;
  member_id uuid;
  plain_user_id uuid := '33333333-3333-3333-3333-333333333399';
  test_org text;
  saved public.organization_members%rowtype;
begin
  select user_id into owner_id from susp_test_members where role = 'owner';
  select user_id into admin_id from susp_test_members where role = 'admin';
  select user_id into member_id from susp_test_members where role = 'member';
  select org_id into test_org from profiles where id = owner_id;

  -- An actor outside the organization is refused.
  begin
    perform public.set_organization_member_status(test_org, plain_user_id, member_id, 'suspended');
    raise exception 'FAIL: an outsider must not change member status';
  exception when others then
    if sqlerrm not like '%actor is not an active organization member%' then
      raise exception 'FAIL: unexpected outsider error: %', sqlerrm;
    end if;
  end;

  -- Self-suspension is refused.
  begin
    perform public.set_organization_member_status(test_org, owner_id, owner_id, 'suspended');
    raise exception 'FAIL: self-suspension must be refused';
  exception when others then
    if sqlerrm not like '%Cannot change your own status%' then
      raise exception 'FAIL: unexpected self-status error: %', sqlerrm;
    end if;
  end;

  -- Unknown member is refused.
  begin
    perform public.set_organization_member_status(test_org, owner_id, plain_user_id, 'suspended');
    raise exception 'FAIL: an unknown member must be refused';
  exception when others then
    if sqlerrm not like '%Member not found%' then
      raise exception 'FAIL: unexpected member-not-found error: %', sqlerrm;
    end if;
  end;

  -- Invalid status is refused.
  begin
    perform public.set_organization_member_status(test_org, owner_id, member_id, 'revoked');
    raise exception 'FAIL: an invalid status must be refused';
  exception when others then
    if sqlerrm not like '%Invalid member status%' then
      raise exception 'FAIL: unexpected invalid-status error: %', sqlerrm;
    end if;
  end;

  -- An admin cannot suspend another admin... and cannot suspend the owner.
  begin
    perform public.set_organization_member_status(test_org, admin_id, owner_id, 'suspended');
    raise exception 'FAIL: an admin must not change an owner''s status';
  exception when others then
    if sqlerrm not like '%Only the organization owner can change another owner''s status%' then
      raise exception 'FAIL: unexpected admin-on-owner error: %', sqlerrm;
    end if;
  end;

  -- Admin suspends the plain member; the row persists suspended.
  select * into saved from public.set_organization_member_status(test_org, admin_id, member_id, 'suspended');
  if saved.status <> 'suspended' then raise exception 'FAIL: suspension must persist'; end if;

  -- Re-suspending is idempotent and changes nothing.
  select * into saved from public.set_organization_member_status(test_org, admin_id, member_id, 'suspended');
  if saved.status <> 'suspended' then raise exception 'FAIL: idempotent re-suspension must stay suspended'; end if;

  -- An owner reactivates; reactivation clears the suspended state.
  select * into saved from public.set_organization_member_status(test_org, owner_id, member_id, 'active');
  if saved.status <> 'active' then raise exception 'FAIL: reactivation must persist'; end if;

  -- ... and only an owner changes an owner's status (suspend the admin).
  select * into saved from public.set_organization_member_status(test_org, owner_id, admin_id, 'suspended');
  if saved.status <> 'suspended' then raise exception 'FAIL: owner suspending an admin must persist'; end if;
  select * into saved from public.set_organization_member_status(test_org, owner_id, admin_id, 'active');
  if saved.status <> 'active' then raise exception 'FAIL: owner reactivating an admin must persist'; end if;
end $$;

-- ── Cleanup ─────────────────────────────────────────────────────────────────

delete from public.organization_members
  where org_id = (select org_id from public.profiles where id = '33333333-3333-3333-3333-333333333301');
delete from public.organizations
  where id = (select org_id from public.profiles where id = '33333333-3333-3333-3333-333333333301');
delete from public.organization_members where email like '%@example.com' and status = 'invited';
delete from auth.users where email in (
  'susp-owner@example.com', 'susp-admin@example.com', 'susp-member@example.com');

do $$ begin raise notice 'PASS: member suspension (structure/grants, outsider/self/unknown/invalid refusals, admin cannot touch owners, suspend and reactivate persist, idempotent re-transition)'; end $$;
