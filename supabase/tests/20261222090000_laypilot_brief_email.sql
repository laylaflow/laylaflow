-- Regression test for 20261222090000_laypilot_brief_email.sql.
-- Run against a disposable database after every migration has been applied.

do $$
declare
  org_a text := 'org_brief_a';
  u_on uuid := gen_random_uuid();
  u_off uuid := gen_random_uuid();
  u_viewer uuid := gen_random_uuid();
  u_gone uuid := gen_random_uuid();
  n integer;
  r record;
  rejected boolean := false;
begin
  insert into auth.users (id) values (u_on), (u_off), (u_viewer), (u_gone) on conflict (id) do nothing;
  delete from public.organization_members where user_id in (u_on, u_off, u_viewer, u_gone);
  insert into public.organizations (id, name, slug) values (org_a, 'Brief A', org_a) on conflict (id) do nothing;
  insert into public.organization_members (org_id, user_id, email, role, status) values
    (org_a, u_on, 'on@brief.test', 'member', 'active'),
    (org_a, u_off, 'off@brief.test', 'member', 'active'),
    (org_a, u_viewer, 'viewer@brief.test', 'viewer', 'active'),
    (org_a, u_gone, 'gone@brief.test', 'member', 'active');
  -- A removed member has no organization_members row; the schema models removal by deleting membership.
  delete from public.organization_members where org_id = org_a and user_id = u_gone;
  insert into public.laypilot_brief_email (org_id, user_id, email_enabled) values
    (org_a, u_on, true), (org_a, u_off, false), (org_a, u_viewer, true), (org_a, u_gone, true);

  -- Only the service role may claim.
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  begin
    perform * from public.claim_laypilot_brief_emails();
  exception when others then
    if sqlerrm <> 'service_role required' then raise; end if;
    rejected := true;
  end;
  if not rejected then raise exception 'claim must be service_role only'; end if;
  perform set_config('request.jwt.claim.role', 'service_role', true);

  -- Opted in, active, non-viewer: claimed once. Off, viewer and removed are not.
  select count(*) into n from public.claim_laypilot_brief_emails() c where c.org_id = org_a;
  if n <> 1 then raise exception 'expected exactly the opted-in active member, got %', n; end if;
  select count(*) into n from public.claim_laypilot_brief_emails() c where c.org_id = org_a;
  if n <> 0 then raise exception 'a person must not be claimed twice inside the interval'; end if;

  -- Releasing puts the previous time back so the next sweep retries.
  perform public.release_laypilot_brief_email(org_a, u_on, null);
  select * into r from public.claim_laypilot_brief_emails() c where c.org_id = org_a;
  if r.user_id is distinct from u_on or r.email <> 'on@brief.test' or r.previous_sent_at is not null then
    raise exception 'released person must be claimable again with no previous time';
  end if;

  -- Due again once the interval has passed.
  update public.laypilot_brief_email set last_sent_at = now() - interval '24 hours' where org_id = org_a and user_id = u_on;
  select count(*) into n from public.claim_laypilot_brief_emails() c where c.org_id = org_a;
  if n <> 1 then raise exception 'a person is due again after the interval'; end if;

  -- Deleting the user removes the row.
  delete from public.organization_members where user_id = u_off;
  delete from auth.users where id = u_off;
  if exists (select 1 from public.laypilot_brief_email where user_id = u_off) then raise exception 'row must go with the user'; end if;
end $$;
