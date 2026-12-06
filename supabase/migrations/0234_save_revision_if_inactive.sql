-- Assistant (MCP) saves must only touch workflows that are switched off.
-- The MCP tools check is_active just before saving, but a person could switch
-- the workflow on in between. This wrapper takes the row lock first, refuses
-- when the workflow is active, then delegates to save_workflow_revision in the
-- same transaction, so the check and the save cannot be split by a concurrent
-- activation (update_workflow_metadata locks the same row).
create or replace function public.save_workflow_revision_if_inactive(
  p_workflow_id text,
  p_definition jsonb,
  p_version integer,
  p_user_id uuid,
  p_actor_user_id uuid,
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
  locked_active boolean;
  saved_workflow workflows%rowtype;
begin
  select is_active into locked_active from workflows where id = p_workflow_id for update;
  if not found then raise exception 'workflow not found'; end if;
  if locked_active then raise exception 'workflow is switched on; switch it off before an assistant changes it'; end if;
  select * into saved_workflow from public.save_workflow_revision(
    p_workflow_id, p_definition, p_version, p_user_id, p_actor_user_id,
    false, p_is_valid, p_validation_errors, p_name, p_description
  );
  return saved_workflow;
end;
$$;

revoke all on function public.save_workflow_revision_if_inactive(text, jsonb, integer, uuid, uuid, boolean, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.save_workflow_revision_if_inactive(text, jsonb, integer, uuid, uuid, boolean, jsonb, text, text) to service_role;

comment on function public.save_workflow_revision_if_inactive(text, jsonb, integer, uuid, uuid, boolean, jsonb, text, text) is
  'Like save_workflow_revision but refuses, under the row lock, when the workflow is active. Used by assistant (MCP) writes.';
