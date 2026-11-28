-- Final workflow authorization defense-in-depth.
-- The application already requires owner/admin for workflow mutations, but the
-- SECURITY DEFINER RPCs must enforce the same policy at the database boundary.
-- This prevents a future API regression or an internal service misuse from
-- turning an active member into a workflow administrator.

create or replace function public.create_workflow_with_version(
  p_workflow_id text,
  p_project_id text,
  p_name text,
  p_description text,
  p_definition jsonb,
  p_is_valid boolean,
  p_validation_errors jsonb,
  p_user_id uuid,
  p_actor_user_id uuid
)
returns workflows
language plpgsql
security definer
set search_path = public
as $$
declare
  project_org text;
  actor_role text;
  saved workflows%rowtype;
begin
  if p_user_id <> p_actor_user_id then raise exception 'actor and creator must match'; end if;
  select org_id into project_org from projects where id = p_project_id for share;
  if project_org is null then raise exception 'project not found'; end if;
  select role into actor_role from organization_members
    where org_id = project_org and user_id = p_actor_user_id and status = 'active';
  if actor_role is null then raise exception 'actor is not an active organization member'; end if;
  if actor_role not in ('owner','admin') then raise exception 'actor is not authorized to create workflows'; end if;

  insert into workflows(id, project_id, name, description, definition, version, is_active, is_valid, validation_errors)
  values (p_workflow_id, p_project_id, p_name, coalesce(p_description, ''), p_definition, 1, false, p_is_valid, coalesce(p_validation_errors, '[]'::jsonb))
  returning * into saved;

  insert into workflow_versions(workflow_id, version, definition, created_by)
  values (p_workflow_id, 1, p_definition, p_user_id);
  return saved;
end;
$$;

create or replace function public.update_workflow_metadata(
  p_workflow_id text,
  p_actor_user_id uuid,
  p_name text,
  p_description text,
  p_is_active boolean
)
returns workflows
language plpgsql
security definer
set search_path = public
as $$
declare
  current_workflow workflows%rowtype;
  workflow_org text;
  actor_role text;
  saved workflows%rowtype;
begin
  select w.* into current_workflow from workflows w where w.id = p_workflow_id for update;
  if not found then raise exception 'workflow not found'; end if;
  select p.org_id into workflow_org from projects p where p.id = current_workflow.project_id;
  if workflow_org is null then raise exception 'workflow project not found'; end if;
  select role into actor_role from organization_members
    where org_id = workflow_org and user_id = p_actor_user_id and status = 'active';
  if actor_role is null then raise exception 'actor is not an active organization member'; end if;
  if actor_role not in ('owner','admin') then raise exception 'actor is not authorized to update workflows'; end if;
  if coalesce(p_is_active, current_workflow.is_active) and not current_workflow.is_valid then
    raise exception 'cannot activate invalid workflow';
  end if;

  update workflows
    set name = coalesce(p_name, name),
        description = coalesce(p_description, description),
        is_active = coalesce(p_is_active, is_active),
        updated_at = now()
  where id = p_workflow_id
  returning * into saved;
  return saved;
end;
$$;

create or replace function public.save_workflow_revision(
  p_workflow_id text,
  p_definition jsonb,
  p_version integer,
  p_user_id uuid,
  p_actor_user_id uuid,
  p_is_active boolean,
  p_is_valid boolean,
  p_validation_errors jsonb,
  p_name text default null,
  p_description text default null
)
returns workflows
language plpgsql
security definer
set search_path = public
as $$
declare
  current_workflow workflows%rowtype;
  workflow_org text;
  actor_role text;
  saved_workflow workflows%rowtype;
begin
  if p_user_id <> p_actor_user_id then raise exception 'actor and revision creator must match'; end if;
  if p_version < 1 then raise exception 'workflow version must be positive'; end if;
  select * into current_workflow from workflows where id = p_workflow_id for update;
  if not found then raise exception 'workflow not found'; end if;
  select p.org_id into workflow_org from projects p where p.id = current_workflow.project_id;
  if workflow_org is null then raise exception 'workflow project not found'; end if;
  select role into actor_role from organization_members
    where org_id = workflow_org and user_id = p_actor_user_id and status = 'active';
  if actor_role is null then raise exception 'actor is not an active organization member'; end if;
  if actor_role not in ('owner','admin') then raise exception 'actor is not authorized to update workflows'; end if;
  if p_version <> current_workflow.version + 1 then raise exception 'workflow revision must increment exactly once from the current version'; end if;
  if p_is_active and not p_is_valid then raise exception 'cannot activate invalid workflow'; end if;

  insert into workflow_versions(workflow_id, version, definition, created_by)
  values (p_workflow_id, p_version, p_definition, p_user_id);
  update workflows
    set definition = p_definition,
        version = p_version,
        is_active = p_is_active,
        is_valid = p_is_valid,
        validation_errors = coalesce(p_validation_errors, '[]'::jsonb),
        name = coalesce(p_name, name),
        description = coalesce(p_description, description),
        updated_at = now()
  where id = p_workflow_id
  returning * into saved_workflow;
  return saved_workflow;
end;
$$;

revoke all on function public.create_workflow_with_version(text, text, text, text, jsonb, boolean, jsonb, uuid, uuid) from public, anon, authenticated;
revoke all on function public.update_workflow_metadata(text, uuid, text, text, boolean) from public, anon, authenticated;
revoke all on function public.save_workflow_revision(text, jsonb, integer, uuid, uuid, boolean, boolean, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.create_workflow_with_version(text, text, text, text, jsonb, boolean, jsonb, uuid, uuid) to service_role;
grant execute on function public.update_workflow_metadata(text, uuid, text, text, boolean) to service_role;
grant execute on function public.save_workflow_revision(text, jsonb, integer, uuid, uuid, boolean, boolean, jsonb, text, text) to service_role;
