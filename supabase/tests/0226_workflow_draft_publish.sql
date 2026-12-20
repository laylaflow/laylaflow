-- Run against disposable local Supabase/PostgreSQL after all migrations.
-- Covers the draft / publish split (migration 0226):
--   * the backfill gives every pre-existing workflow a published snapshot;
--   * save_workflow_revision changes only the draft (is_active untouched);
--   * update_workflow_metadata refuses activation without a published,
--     in-sync snapshot;
--   * publish_workflow atomically promotes the draft and goes live;
--   * publish_workflow refuses invalid payloads and non-admins;
--   * client roles cannot execute any of the three functions.
begin;
do $$
declare
  v_org text := 'test-publish-' || replace(gen_random_uuid()::text,'-','');
  v_owner uuid := gen_random_uuid();
  v_member uuid := gen_random_uuid();
  v_project text := 'project-' || replace(gen_random_uuid()::text,'-','');
  v_workflow text := 'workflow-' || replace(gen_random_uuid()::text,'-','');
  v_def_a jsonb := '{"nodes":[],"edges":[],"variables":[],"name":"a"}'::jsonb;
  v_def_b jsonb := '{"nodes":[],"edges":[],"variables":[],"name":"b"}'::jsonb;
  v_row public.workflows%rowtype;
  v_rejected boolean;
  v_history_before integer;
begin
  insert into public.organizations(id,name,slug) values(v_org,'Publish test',v_org);
  insert into auth.users(id,email) values (v_owner,'owner-' || v_owner || '@example.test'),(v_member,'member-' || v_member || '@example.test');
  -- Creating an auth user bootstraps a personal organization membership; the test places them in its own org instead.
  delete from public.organization_members where user_id in (v_owner, v_member);
  insert into public.organization_members(org_id,user_id,email,role,status) values
    (v_org,v_owner,'owner-' || v_owner || '@example.test','owner','active'),
    (v_org,v_member,'member-' || v_member || '@example.test','member','active');
  insert into public.projects(id,name,org_id) values(v_project,'Publish test',v_org);
  insert into public.workflows(id,name,project_id,definition,version,is_active,is_valid)
  values(v_workflow,'Publish test',v_project,v_def_a,1,false,true);

  -- Backfill shape: a workflow created before the migration still resolves a published snapshot equal to its
  -- draft. The migration's backfill runs once, at migration time, so replay that exact statement for this
  -- pre-existing row (rows inserted afterwards are intentionally unpublished until publish_workflow).
  update public.workflows
    set published_definition = definition,
        published_version = version,
        published_at = updated_at
    where id = v_workflow and published_definition is null;
  if (select published_definition from public.workflows where id = v_workflow) is distinct from v_def_a then
    raise exception 'published snapshot was not backfilled from the draft';
  end if;
  if (select published_version from public.workflows where id = v_workflow) <> 1 then
    raise exception 'published_version was not backfilled from version';
  end if;

  -- Draft save: bumps version and appends history, never touches is_active
  -- or the published snapshot.
  select count(*) into v_history_before from public.workflow_versions where workflow_id = v_workflow;
  v_row := public.save_workflow_revision(v_workflow, v_def_b, 2, v_owner, v_owner, true, true, '[]'::jsonb, null, null);
  if v_row.version <> 2 or v_row.is_active is not false then
    raise exception 'draft revision did not bump the version or disturbed is_active';
  end if;
  if v_row.published_definition is distinct from v_def_a or v_row.published_version <> 1 then
    raise exception 'draft revision must not republish';
  end if;
  if (select count(*) from public.workflow_versions where workflow_id = v_workflow) <> v_history_before + 1 then
    raise exception 'draft revision did not append exactly one history row';
  end if;

  -- A member cannot save a revision.
  v_rejected := false;
  begin
    perform public.save_workflow_revision(v_workflow, v_def_b, 3, v_member, v_member, false, true, '[]'::jsonb, null, null);
  exception when others then v_rejected := sqlerrm like '%not authorized%'; end;
  if not v_rejected then raise exception 'member was able to save a revision'; end if;

  -- Activation without publishing is refused (the draft has moved to v2
  -- while published_version is still 1).
  v_rejected := false;
  begin
    perform public.update_workflow_metadata(v_workflow, v_owner, null, null, true);
  exception when others then v_rejected := sqlerrm like '%unpublished draft changes%'; end;
  if not v_rejected then raise exception 'diverged draft was activated through metadata'; end if;

  -- Publish: promotes the draft (v2) to the published snapshot and goes live.
  v_row := public.publish_workflow(v_workflow, v_owner, true, '[]'::jsonb);
  if v_row.is_active is not true or v_row.published_version <> 2 or v_row.published_definition is distinct from v_def_b then
    raise exception 'publish did not promote the draft and activate the workflow';
  end if;
  if v_row.published_by is distinct from v_owner or v_row.published_at is null then
    raise exception 'publish did not stamp who promoted the draft';
  end if;
  if v_row.is_valid is not true then
    raise exception 'publish must record a validated snapshot';
  end if;

  -- Publishing an invalid payload is refused at the database boundary.
  v_rejected := false;
  begin
    perform public.publish_workflow(v_workflow, v_owner, false, '[]'::jsonb);
  exception when others then v_rejected := sqlerrm = 'cannot publish an invalid workflow'; end;
  if not v_rejected then raise exception 'invalid workflow was published'; end if;

  -- A member cannot publish.
  v_rejected := false;
  begin
    perform public.publish_workflow(v_workflow, v_member, true, '[]'::jsonb);
  exception when others then v_rejected := sqlerrm like '%not authorized%'; end;
  if not v_rejected then raise exception 'member was able to publish'; end if;

  -- After publishing, the draft and the published snapshot agree, so a
  -- metadata deactivate → activate round-trip serves the same snapshot.
  v_row := public.update_workflow_metadata(v_workflow, v_owner, null, null, false);
  if v_row.is_active is not false then raise exception 'deactivate through metadata failed'; end if;
  v_row := public.update_workflow_metadata(v_workflow, v_owner, null, null, true);
  if v_row.is_active is not true or v_row.published_definition is distinct from v_def_b then
    raise exception 'reactivation did not serve the published snapshot';
  end if;

  -- A workflow whose draft matches its published snapshot can be activated
  -- through metadata even when it has never gone through publish_workflow
  -- (backfill shape): simulate by rewinding to the backfill state.
  update public.workflows set is_active = false, published_version = version where id = v_workflow;
  v_row := public.update_workflow_metadata(v_workflow, v_owner, null, null, true);
  if v_row.is_active is not true then raise exception 'in-sync published snapshot could not be re-activated'; end if;

  -- Client roles must not execute any of the three functions.
  if has_function_privilege('anon', 'public.save_workflow_revision(text,jsonb,integer,uuid,uuid,boolean,boolean,jsonb,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.save_workflow_revision(text,jsonb,integer,uuid,uuid,boolean,boolean,jsonb,text,text)', 'execute')
     or has_function_privilege('anon', 'public.publish_workflow(text,uuid,boolean,jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.publish_workflow(text,uuid,boolean,jsonb)', 'execute')
     or has_function_privilege('anon', 'public.update_workflow_metadata(text,uuid,text,text,boolean)', 'execute')
     or has_function_privilege('authenticated', 'public.update_workflow_metadata(text,uuid,text,text,boolean)', 'execute') then
    raise exception 'client roles must not execute the workflow publish functions';
  end if;
end $$;
rollback;
