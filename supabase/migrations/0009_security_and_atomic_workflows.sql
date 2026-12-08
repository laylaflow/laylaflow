-- Production hardening for SECURITY DEFINER RPCs and workflow state transitions.
-- These functions are server-only primitives and must never be callable by anon/authenticated clients.

revoke all on function public.try_acquire_credential_refresh_lock(text, uuid, integer) from public;
revoke all on function public.try_acquire_credential_refresh_lock(text, uuid, integer) from anon;
revoke all on function public.try_acquire_credential_refresh_lock(text, uuid, integer) from authenticated;
grant execute on function public.try_acquire_credential_refresh_lock(text, uuid, integer) to service_role;

revoke all on function public.release_credential_refresh_lock(text, uuid) from public;
revoke all on function public.release_credential_refresh_lock(text, uuid) from anon;
revoke all on function public.release_credential_refresh_lock(text, uuid) from authenticated;
grant execute on function public.release_credential_refresh_lock(text, uuid) to service_role;

revoke all on function public.consume_oauth_state(text) from public;
revoke all on function public.consume_oauth_state(text) from anon;
revoke all on function public.consume_oauth_state(text) from authenticated;
grant execute on function public.consume_oauth_state(text) to service_role;

revoke all on function public.is_org_member(text) from public;
revoke all on function public.is_org_member(text) from anon;
grant execute on function public.is_org_member(text) to authenticated;

drop function if exists public.create_workflow_with_version(text, text, text, text, jsonb, boolean, jsonb, uuid);
create or replace function public.create_workflow_with_version(
  p_workflow_id text,
  p_project_id text,
  p_name text,
  p_description text,
  p_definition jsonb,
  p_is_valid boolean,
  p_validation_errors jsonb,
  p_user_id uuid
)
returns workflows
language plpgsql
security definer
set search_path = public
as $$
declare
  saved workflows%rowtype;
begin
  insert into workflows(
    id, project_id, name, description, definition,
    version, is_active, is_valid, validation_errors
  ) values (
    p_workflow_id, p_project_id, p_name, coalesce(p_description, ''),
    p_definition, 1, false, p_is_valid, coalesce(p_validation_errors, '[]'::jsonb)
  ) returning * into saved;

  insert into workflow_versions(workflow_id, version, definition, created_by)
  values (p_workflow_id, 1, p_definition, p_user_id);

  return saved;
end;
$$;

revoke all on function public.create_workflow_with_version(text, text, text, text, jsonb, boolean, jsonb, uuid) from public;
revoke all on function public.create_workflow_with_version(text, text, text, text, jsonb, boolean, jsonb, uuid) from anon;
revoke all on function public.create_workflow_with_version(text, text, text, text, jsonb, boolean, jsonb, uuid) from authenticated;
grant execute on function public.create_workflow_with_version(text, text, text, text, jsonb, boolean, jsonb, uuid) to service_role;

drop function if exists public.update_workflow_metadata(text, text, text, boolean);
create or replace function public.update_workflow_metadata(
  p_workflow_id text,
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
  saved workflows%rowtype;
begin
  select * into current_workflow
  from workflows
  where id = p_workflow_id
  for update;

  if not found then raise exception 'workflow not found'; end if;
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

revoke all on function public.update_workflow_metadata(text, text, text, boolean) from public;
revoke all on function public.update_workflow_metadata(text, text, text, boolean) from anon;
revoke all on function public.update_workflow_metadata(text, text, text, boolean) from authenticated;
grant execute on function public.update_workflow_metadata(text, text, text, boolean) to service_role;

-- Store webhook signing secrets encrypted at rest. Existing plaintext secrets are
-- intentionally retained temporarily for a deployment-time migration; application
-- code transparently upgrades legacy rows on first successful verification.
alter table webhooks add column if not exists secret_encrypted text;
alter table webhooks alter column secret drop not null;
