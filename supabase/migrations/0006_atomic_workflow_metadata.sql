-- Make workflow revisions fully atomic across definition, version, activation,
-- validation state, and editable metadata.

drop function if exists public.save_workflow_revision(text, jsonb, integer, uuid, boolean, boolean, jsonb);

create or replace function public.save_workflow_revision(
  p_workflow_id text,
  p_definition jsonb,
  p_version integer,
  p_user_id uuid,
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
  saved_workflow workflows%rowtype;
begin
  if p_version < 1 then raise exception 'workflow version must be positive'; end if;

  select * into current_workflow
  from workflows
  where id = p_workflow_id
  for update;

  if not found then raise exception 'workflow not found'; end if;
  if p_version <> current_workflow.version + 1 then
    raise exception 'workflow revision must increment exactly once from the current version';
  end if;
  if p_is_active and not p_is_valid then
    raise exception 'cannot activate invalid workflow';
  end if;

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

revoke all on function public.save_workflow_revision(text, jsonb, integer, uuid, boolean, boolean, jsonb, text, text) from public;
revoke all on function public.save_workflow_revision(text, jsonb, integer, uuid, boolean, boolean, jsonb, text, text) from anon;
revoke all on function public.save_workflow_revision(text, jsonb, integer, uuid, boolean, boolean, jsonb, text, text) from authenticated;
grant execute on function public.save_workflow_revision(text, jsonb, integer, uuid, boolean, boolean, jsonb, text, text) to service_role;
