-- Invitation lifecycle (migration 0114): expiry, resend refresh, grants.
--
-- Layer 1: structural assertions (expires_at column, refresh RPC signature,
--   grants, updated function signatures still executable by service_role).
-- Layer 2: functional assertions —
--   create_organization_invitation stamps a 14-day expiry on new rows,
--   re-inviting refreshes the clock instead of duplicating the row,
--   activate_existing_organization_member refuses an expired pending row,
--   activate still succeeds for an unexpired row and clears expires_at,
--   refresh_organization_invitation re-arms the clock for authorized actors,
--     refuses non-pending rows and refuses admins on owner invitations,
--   handle_new_user binds an unexpired invite at signup, lets an expired
--     invitee sign up unbound (own organization) instead of raising, and
--     keeps an unmatched invitation marker fail-closed.
--
-- Fixture state is built through the real auth bootstrap: inserting into
-- auth.users fires handle_new_user, which creates each actor's organization,
-- profile and owner membership. The admin joins the owner's organization
-- through the product RPC itself, so every fixture row satisfies the
-- membership integrity constraints of migration 0022.

-- ── Layer 1: structure ──────────────────────────────────────────────────────

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_members'
      and column_name = 'expires_at' and data_type = 'timestamp with time zone'
  ) then
    raise exception 'FAIL: organization_members.expires_at must exist as timestamptz';
  end if;
  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'refresh_organization_invitation'
  ) then
    raise exception 'FAIL: refresh_organization_invitation must exist';
  end if;
  if not has_function_privilege('service_role', 'public.refresh_organization_invitation(text,uuid,uuid)', 'execute') then
    raise exception 'FAIL: refresh_organization_invitation must be executable by service_role';
  end if;
  if has_function_privilege('anon', 'public.refresh_organization_invitation(text,uuid,uuid)', 'execute')
    or has_function_privilege('authenticated', 'public.refresh_organization_invitation(text,uuid,uuid)', 'execute') then
    raise exception 'FAIL: refresh_organization_invitation must not be executable by anon or authenticated';
  end if;
  if not has_function_privilege('service_role', 'public.create_organization_invitation(text,uuid,text,text)', 'execute') then
    raise exception 'FAIL: create_organization_invitation must remain executable by service_role';
  end if;
  if not has_function_privilege('service_role', 'public.activate_existing_organization_member(text,uuid,text,text,uuid)', 'execute') then
    raise exception 'FAIL: activate_existing_organization_member must remain executable by service_role';
  end if;
end $$;

-- ── Layer 2: fixtures ───────────────────────────────────────────────────────

create temp table inv_test_standalone_orgs(id text primary key);

do $$
declare
  owner_id uuid := '11111111-1111-1111-1111-111111111101';
  admin_id uuid := '11111111-1111-1111-1111-111111111102';
  test_org text;
  saved public.organization_members%rowtype;
begin
  -- Bootstrap the owner through the real auth trigger (plain signup, no
  -- invitation marker): gets an organization, profile and owner seat.
  insert into auth.users(id, email) values (owner_id, 'inv-owner@example.com');

  select org_id into test_org from profiles where id = owner_id;
  if test_org is null then raise exception 'FAIL: the auth trigger must bootstrap the owner'; end if;

  -- The admin joins through the REAL invitation path (a user may hold only
  -- one active membership, so the admin must not bootstrap a second org):
  -- invite first, then sign up with the invitation marker so the trigger
  -- binds the pending row.
  select * into saved from public.create_organization_invitation(
    test_org, owner_id, 'inv-admin@example.com', 'admin');
  if saved.status <> 'invited' or saved.expires_at is null then
    raise exception 'FAIL: the admin invitation must be pending with an expiry';
  end if;

  insert into auth.users(id, email, raw_user_meta_data)
  values (admin_id, 'inv-admin@example.com', jsonb_build_object('invited_org_id', test_org));

  if not exists (
    select 1 from public.organization_members
    where org_id = test_org and user_id = admin_id and status = 'active' and role = 'admin'
  ) then
    raise exception 'FAIL: the admin fixture must bind through the invitation at signup';
  end if;
end $$;

-- ── Layer 2: functional assertions ──────────────────────────────────────────

-- create_organization_invitation stamps a 14-day expiry.
do $$
declare
  owner_id uuid := '11111111-1111-1111-1111-111111111101';
  test_org text;
  saved public.organization_members%rowtype;
begin
  select org_id into test_org from profiles where id = owner_id;
  select * into saved from public.create_organization_invitation(
    test_org, owner_id, 'fresh@example.com', 'member');
  if not found then raise exception 'FAIL: the invitation row must be returned'; end if;
  if saved.user_id is not null then raise exception 'FAIL: a fresh invitation must have no user'; end if;
  if saved.expires_at is null then raise exception 'FAIL: a fresh invitation must carry an expiry'; end if;
  if saved.expires_at < now() + interval '13 days' or saved.expires_at > now() + interval '15 days' then
    raise exception 'FAIL: the invitation expiry must be about 14 days out';
  end if;
end $$;

-- Re-inviting the same email moves the row instead of duplicating it, and
-- re-arms the clock.
do $$
declare
  owner_id uuid := '11111111-1111-1111-1111-111111111101';
  test_org text;
  first_expiry timestamptz;
  pending_count int;
  saved public.organization_members%rowtype;
begin
  select org_id into test_org from profiles where id = owner_id;
  select expires_at into first_expiry from public.organization_members
  where org_id = test_org and email = 'fresh@example.com';

  update public.organization_members set expires_at = now() + interval '1 hour'
  where org_id = test_org and email = 'fresh@example.com';

  select * into saved from public.create_organization_invitation(
    test_org, owner_id, 'fresh@example.com', 'admin');
  if saved.role <> 'admin' then raise exception 'FAIL: re-invite must adopt the new role'; end if;
  select count(*) into pending_count from public.organization_members
  where org_id = test_org and email = 'fresh@example.com' and status = 'invited';
  if pending_count <> 1 then raise exception 'FAIL: re-invite must not duplicate the pending row'; end if;
  if saved.expires_at < now() + interval '13 days' then
    raise exception 'FAIL: re-invite must re-arm the 14-day expiry';
  end if;
  if saved.expires_at = first_expiry then raise exception 'FAIL: re-invite must move the expiry, not keep it'; end if;
end $$;

-- Activation refuses an expired pending row and leaves it pending.
do $$
declare
  owner_id uuid := '11111111-1111-1111-1111-111111111101';
  test_org text;
begin
  select org_id into test_org from profiles where id = owner_id;
  update public.organization_members set expires_at = now() - interval '1 minute'
  where org_id = test_org and email = 'fresh@example.com';

  begin
    perform public.activate_existing_organization_member(
      test_org, '22222222-2222-2222-2222-222222222201', 'fresh@example.com', 'member', owner_id);
    raise exception 'FAIL: activating an expired invitation must be refused';
  exception when others then
    if sqlerrm not like '%Organization invitation has expired%' then
      raise exception 'FAIL: unexpected activation error for expired invite: %', sqlerrm;
    end if;
  end;

  if not exists (
    select 1 from public.organization_members
    where org_id = test_org and email = 'fresh@example.com' and status = 'invited' and user_id is null
  ) then
    raise exception 'FAIL: the expired invitation row must remain pending and unbound';
  end if;
end $$;

-- Activation of an unexpired pending row binds it and clears the expiry.
do $$
declare
  owner_id uuid := '11111111-1111-1111-1111-111111111101';
  test_org text;
  saved public.organization_members%rowtype;
begin
  select org_id into test_org from profiles where id = owner_id;
  update public.organization_members set expires_at = now() + interval '10 days'
  where org_id = test_org and email = 'fresh@example.com';

  -- The activation path serves an existing account whose previous
  -- organization removed it (0010 clears profiles.org_id and deletes the
  -- membership row on removal). Build that account through the real auth
  -- bootstrap, then clear the seat so it can join this organization.
  insert into auth.users(id, email)
  values ('22222222-2222-2222-2222-222222222202', 'fresh@example.com');
  delete from public.organization_members where user_id = '22222222-2222-2222-2222-222222222202';
  update profiles set org_id = null where id = '22222222-2222-2222-2222-222222222202';

  select * into saved from public.activate_existing_organization_member(
    test_org, '22222222-2222-2222-2222-222222222202', 'fresh@example.com', 'admin', owner_id);
  if saved.status <> 'active' or saved.user_id is null then
    raise exception 'FAIL: an unexpired invitation must activate';
  end if;
  if saved.expires_at is not null then raise exception 'FAIL: activation must clear the expiry'; end if;
  if saved.role <> 'admin' then raise exception 'FAIL: activation must adopt the requested role'; end if;
end $$;

-- refresh_organization_invitation: authorized actor re-arms the clock.
do $$
declare
  owner_id uuid := '11111111-1111-1111-1111-111111111101';
  test_org text;
  saved public.organization_members%rowtype;
begin
  select org_id into test_org from profiles where id = owner_id;
  select * into saved from public.create_organization_invitation(
    test_org, owner_id, 'refreshable@example.com', 'member');
  update public.organization_members set expires_at = now() - interval '1 minute'
  where id = saved.id;

  select * into saved from public.refresh_organization_invitation(test_org, owner_id, saved.id);
  if saved.expires_at < now() + interval '13 days' then
    raise exception 'FAIL: refresh must re-arm the 14-day expiry';
  end if;
  if saved.status <> 'invited' or saved.user_id is not null then
    raise exception 'FAIL: refresh must leave the row pending and unbound';
  end if;
end $$;

-- refresh_organization_invitation: refuses rows that are not pending.
do $$
declare
  owner_id uuid := '11111111-1111-1111-1111-111111111101';
  admin_id uuid := '11111111-1111-1111-1111-111111111102';
  test_org text;
  target_id text;
begin
  select org_id into test_org from profiles where id = owner_id;
  select id into target_id from public.organization_members
  where org_id = test_org and user_id = admin_id;
  begin
    perform public.refresh_organization_invitation(test_org, owner_id, target_id);
    raise exception 'FAIL: refreshing an active membership must be refused';
  exception when others then
    if sqlerrm not like '%Invitation not found%' then
      raise exception 'FAIL: unexpected refresh error for active member: %', sqlerrm;
    end if;
  end;
end $$;

-- refresh_organization_invitation: only an owner resends an owner invitation.
do $$
declare
  owner_id uuid := '11111111-1111-1111-1111-111111111101';
  admin_id uuid := '11111111-1111-1111-1111-111111111102';
  test_org text;
  saved public.organization_members%rowtype;
begin
  select org_id into test_org from profiles where id = owner_id;
  select * into saved from public.create_organization_invitation(
    test_org, owner_id, 'owner-seat@example.com', 'owner');
  update public.organization_members set expires_at = now() - interval '1 minute' where id = saved.id;

  begin
    perform public.refresh_organization_invitation(test_org, admin_id, saved.id);
    raise exception 'FAIL: an admin must not resend an owner invitation';
  exception when others then
    if sqlerrm not like '%only the organization owner can resend an owner invitation%' then
      raise exception 'FAIL: unexpected refresh error for admin on owner invite: %', sqlerrm;
    end if;
  end;

  perform public.refresh_organization_invitation(test_org, owner_id, saved.id);
end $$;

-- handle_new_user: an unexpired invite binds at signup; an expired invite
-- signs the person up unbound with their own organization instead of raising.
-- The function is a trigger function, so it is exercised through the real
-- path: inserting into auth.users fires the handle_new_user trigger.
do $$
declare
  owner_id uuid := '11111111-1111-1111-1111-111111111101';
  test_org text;
  saved public.organization_members%rowtype;
  new_user_id uuid;
  standalone_org text;
begin
  select org_id into test_org from profiles where id = owner_id;

  -- Unexpired invitation: signup binds the membership.
  select * into saved from public.create_organization_invitation(
    test_org, owner_id, 'signup-live@example.com', 'member');

  new_user_id := gen_random_uuid();
  insert into auth.users(id, email, raw_user_meta_data)
  values (new_user_id, 'signup-live@example.com', jsonb_build_object('invited_org_id', test_org));

  if not exists (
    select 1 from public.organization_members
    where org_id = test_org and email = 'signup-live@example.com'
      and status = 'active' and user_id = new_user_id and expires_at is null
  ) then
    raise exception 'FAIL: an unexpired invitation must bind at signup through the auth trigger';
  end if;

  -- Expired invitation: signup must NOT bind and must NOT raise — the person
  -- gets their own organization through the standalone bootstrap.
  select * into saved from public.create_organization_invitation(
    test_org, owner_id, 'signup-expired@example.com', 'member');
  update public.organization_members set expires_at = now() - interval '1 minute' where id = saved.id;

  new_user_id := gen_random_uuid();
  insert into auth.users(id, email, raw_user_meta_data)
  values (new_user_id, 'signup-expired@example.com', jsonb_build_object('invited_org_id', test_org));

  if exists (
    select 1 from public.organization_members
    where org_id = test_org and email = 'signup-expired@example.com' and status = 'active'
  ) then
    raise exception 'FAIL: an expired invitation must not bind at signup';
  end if;
  select p.org_id into standalone_org from public.profiles p where p.id = new_user_id;
  if standalone_org is null or standalone_org = test_org then
    raise exception 'FAIL: an expired invitee must be signed up with their own organization';
  end if;
  insert into inv_test_standalone_orgs(id) values (standalone_org);

  -- A signup with an invitation marker that matches NO pending invitation
  -- stays fail-closed (the 0021 contract), now with the expiry distinction.
  begin
    insert into auth.users(id, email, raw_user_meta_data)
    values (gen_random_uuid(), 'signup-orphan@example.com', jsonb_build_object('invited_org_id', test_org));
    raise exception 'FAIL: a signup with an unmatched invitation marker must be refused';
  exception when others then
    if sqlerrm not like '%invalid or expired organization invitation%' then
      raise exception 'FAIL: unexpected error for unmatched invitation marker: %', sqlerrm;
    end if;
  end;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgrelid = 'auth.users'::regclass and not tgisinternal
      and lower(pg_get_triggerdef(oid)) like '%handle_new_user%'
  ) then
    raise exception 'FAIL: auth.users must keep a trigger wired to handle_new_user';
  end if;
end $$;

-- Cleanup: the fixture actors' auth rows (cascades their profiles), the test
-- organization and any standalone organizations created by the expired signup
-- path (cascades membership rows), plus any invite-row remnants.
delete from public.organization_members where org_id in (select id from inv_test_standalone_orgs);
delete from public.organizations where id in (select id from inv_test_standalone_orgs);
delete from public.organization_members
  where org_id = (select org_id from public.profiles where id = '11111111-1111-1111-1111-111111111101');
delete from public.organizations
  where id = (select org_id from public.profiles where id = '11111111-1111-1111-1111-111111111101');
delete from public.organization_members where email like '%@example.com' and status = 'invited';
delete from auth.users where email in (
  'inv-owner@example.com', 'inv-admin@example.com',
  'signup-live@example.com', 'signup-expired@example.com', 'signup-orphan@example.com',
  'fresh@example.com');

do $$ begin raise notice 'PASS: invitation lifecycle (structure/grants, 14-day stamp, re-invite refresh, expired activation refusal, unexpired activation clears expiry, refresh re-arms clock, refresh refuses non-pending and admin-on-owner, auth trigger binds live and passes expired signups through unbound, unmatched marker stays fail-closed)'; end $$;
