-- Run against disposable local Supabase/PostgreSQL after all migrations.
-- Reusable agent skills are tenant-scoped, service-role-only records with bounded content.
begin;
do $$
declare
  v_org text := 'test-agent-skills-' || replace(gen_random_uuid()::text,'-','');
  v_skill uuid;
  v_rejected boolean;
  v_i integer;
  v_count integer;
begin
  insert into public.organizations(id,name,slug)
    values(v_org,'Agent skills test',v_org);

  if not (select relrowsecurity from pg_class where oid='public.agent_skills'::regclass) then
    raise exception 'agent_skills must have row-level security enabled';
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'agent_skills'
      and policyname = 'agent_skills_deny_browser_access'
      and cmd = 'ALL'
      and qual = 'false'
      and with_check = 'false'
  ) then
    raise exception 'agent_skills must have an explicit deny-all policy for browser roles';
  end if;
  if has_table_privilege('anon','public.agent_skills','select')
     or has_table_privilege('anon','public.agent_skills','insert')
     or has_table_privilege('authenticated','public.agent_skills','select')
     or has_table_privilege('authenticated','public.agent_skills','insert') then
    raise exception 'browser roles must not access agent_skills directly';
  end if;
  if not has_table_privilege('service_role','public.agent_skills','select')
     or not has_table_privilege('service_role','public.agent_skills','insert')
     or not has_table_privilege('service_role','public.agent_skills','update')
     or not has_table_privilege('service_role','public.agent_skills','delete') then
    raise exception 'service_role must have the server-side skill CRUD grants';
  end if;

  if not (select relrowsecurity from pg_class where oid='public.agent_skill_org_capacity'::regclass) then
    raise exception 'agent_skill_org_capacity must have row-level security enabled';
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'agent_skill_org_capacity'
      and policyname = 'agent_skill_org_capacity_deny_browser_access'
      and cmd = 'ALL'
      and qual = 'false'
      and with_check = 'false'
  ) then
    raise exception 'capacity counters must have an explicit deny-all browser policy';
  end if;
  if has_table_privilege('anon','public.agent_skill_org_capacity','select')
     or has_table_privilege('authenticated','public.agent_skill_org_capacity','select')
     or has_table_privilege('service_role','public.agent_skill_org_capacity','select') then
    raise exception 'capacity counters must not be directly readable';
  end if;
  if has_function_privilege('anon','public.maintain_agent_skill_org_capacity()','execute')
     or has_function_privilege('authenticated','public.maintain_agent_skill_org_capacity()','execute')
     or has_function_privilege('service_role','public.maintain_agent_skill_org_capacity()','execute') then
    raise exception 'capacity trigger function must not be directly executable';
  end if;

  insert into public.agent_skills(org_id,name,description,instructions)
    values(v_org,'Lead qualification','Qualify inbound leads','1. Verify the request. 2. Check the budget.')
    returning id into v_skill;
  if not exists (select 1 from public.agent_skills where id=v_skill and org_id=v_org and version=1) then
    raise exception 'valid organization skill was not stored';
  end if;

  v_rejected := false;
  begin
    insert into public.agent_skills(org_id,name,instructions)
      values(v_org,'lead QUALIFICATION','Duplicate name');
  exception when unique_violation then v_rejected := true;
  end;
  if not v_rejected then raise exception 'case-insensitive duplicate skill name was accepted'; end if;

  v_rejected := false;
  begin
    insert into public.agent_skills(org_id,name,instructions)
      values(v_org,'Empty procedure','');
  exception when check_violation then v_rejected := true;
  end;
  if not v_rejected then raise exception 'empty skill instructions were accepted'; end if;

  v_rejected := false;
  begin
    insert into public.agent_skills(org_id,name,instructions)
      values(v_org,'Oversized procedure',repeat('x',6001));
  exception when check_violation then v_rejected := true;
  end;
  if not v_rejected then raise exception 'oversized skill instructions were accepted'; end if;

  -- Fill to exactly 50, reject the 51st, then prove deletion releases one slot.
  for v_i in 1..49 loop
    insert into public.agent_skills(org_id,name,instructions)
      values(v_org,'Capacity skill ' || v_i,'Procedure ' || v_i);
  end loop;
  select skill_count into v_count
    from public.agent_skill_org_capacity where org_id=v_org;
  if v_count <> 50 then
    raise exception 'capacity counter expected 50 after filling organization, got %', v_count;
  end if;

  v_rejected := false;
  begin
    insert into public.agent_skills(org_id,name,instructions)
      values(v_org,'Capacity overflow','Must be rejected');
  exception when check_violation then v_rejected := true;
  end;
  if not v_rejected then raise exception '51st organization skill was accepted'; end if;

  delete from public.agent_skills where id=v_skill;
  select skill_count into v_count
    from public.agent_skill_org_capacity where org_id=v_org;
  if v_count <> 49 then
    raise exception 'deleting a skill did not release its capacity slot';
  end if;

  insert into public.agent_skills(org_id,name,instructions)
    values(v_org,'Capacity replacement','Allowed after delete');
  select skill_count into v_count
    from public.agent_skill_org_capacity where org_id=v_org;
  if v_count <> 50 then
    raise exception 'capacity counter did not recover after a deletion';
  end if;

  v_rejected := false;
  begin
    update public.agent_skills set org_id = 'another-org' where org_id=v_org;
  exception when check_violation then v_rejected := true;
  end;
  if not v_rejected then raise exception 'agent skill organization ownership was mutable'; end if;
end $$;
rollback;
