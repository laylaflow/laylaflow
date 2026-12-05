-- Draft / publish split for workflows (backend half of the model).
--
-- Before this migration `workflows.definition` was simultaneously the editor's
-- working draft and the definition production served: the first save on a live
-- workflow changed what the next webhook, schedule or sub-workflow call ran,
-- even when the edit was half-finished. From here on the two are separate:
--
--   `definition`                        the draft — what the canvas edits and
--                                       what test/manual/debug runs execute;
--   `published_definition`              the immutable snapshot production
--                                       serves — webhooks, schedules, event
--                                       triggers, forms, chat, sub-workflows,
--                                       API tokens and MCP runs;
--   `published_version`                 the draft revision number that was
--                                       published (`workflows.version` at the
--                                       moment of the publish), so history and
--                                       execution snapshots line up;
--   `published_at` / `published_by`     who promoted the draft, and when.
--
-- `is_active` keeps its meaning ("production is live") but it can only become
-- true through a publish: the RPC below, or a save that explicitly asks for
-- activation. Saving a draft never flips it, and an invalid draft edit can
-- never silence a live webhook, because the production gate checks activity,
-- not the draft's validation state — the published snapshot was validated at
-- the moment it was promoted.

alter table public.workflows
  add column if not exists published_definition jsonb,
  add column if not exists published_version integer,
  add column if not exists published_at timestamptz,
  add column if not exists published_by uuid;

comment on column public.workflows.published_definition is
  'The definition production serves (webhooks, schedules, event triggers, forms, chat, sub-workflows, API/MCP runs). Null only for workflows created before their first publish; the editor draft lives in definition.';
comment on column public.workflows.published_version is
  'The workflows.version number that was current when the draft was promoted. Equal to version when the draft and the published snapshot match.';
comment on column public.workflows.published_at is
  'When the current published snapshot was promoted from the draft.';
comment on column public.workflows.published_by is
  'The user who promoted the current published snapshot.';

-- Backfill: every existing workflow has been serving its definition directly,
-- so its published snapshot starts as an exact copy. Re-activating or editing
-- afterwards goes through the new publish path.
update public.workflows
  set published_definition = definition,
      published_version = version,
      published_at = updated_at
  where published_definition is null;

-- ─────────────────────────────────────────────────────────────────────────────
-- save_workflow_revision: saving a draft never changes what production serves.
--
-- The signature keeps p_is_active for every existing caller, but the body no
-- longer writes it: the draft save is now purely a history append plus a draft
-- update. Activation happens through publish_workflow (or the route's explicit
-- activate branch that calls it immediately after the revision lands).
-- ─────────────────────────────────────────────────────────────────────────────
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

  -- p_is_active is accepted for signature compatibility and deliberately
  -- ignored: a draft revision never activates, deactivates, or republishes.
  insert into workflow_versions(workflow_id, version, definition, created_by)
  values (p_workflow_id, p_version, p_definition, p_user_id);
  update workflows
    set definition = p_definition,
        version = p_version,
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

comment on function public.save_workflow_revision(text, jsonb, integer, uuid, uuid, boolean, boolean, jsonb, text, text) is
  'Appends a draft revision (workflow_versions row + workflows.definition). p_is_active is accepted for compatibility but ignored since migration 0226: activation is publish_workflow''s job.';

-- ─────────────────────────────────────────────────────────────────────────────
-- update_workflow_metadata: activating serves the last published snapshot, so
-- it is refused when there is nothing published or the draft has moved on —
-- that promotion is publish_workflow's job, not a metadata toggle's.
-- ─────────────────────────────────────────────────────────────────────────────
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
  if coalesce(p_is_active, current_workflow.is_active) then
    if current_workflow.published_version is null then
      raise exception 'workflow has never been published; save it and publish it before activating';
    end if;
    if current_workflow.published_version <> current_workflow.version then
      raise exception 'workflow has unpublished draft changes; publish them before activating';
    end if;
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

-- ─────────────────────────────────────────────────────────────────────────────
-- publish_workflow: promote the current draft to what production serves.
--
-- One atomic statement under the workflow's row lock: copy the draft into the
-- published columns, stamp the promotion, and go live. The caller must already
-- have validated the draft (p_is_valid) — the application's publish route runs
-- the DAG validator and the publish gate before this RPC, and the RPC refuses
-- an invalid payload so the invariant "an active workflow serves a validated
-- snapshot" holds at the database boundary too.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.publish_workflow(
  p_workflow_id text,
  p_actor_user_id uuid,
  p_is_valid boolean,
  p_validation_errors jsonb default null
)
returns workflows
language plpgsql
security definer
set search_path = public
as $$
declare
  workflow_org text;
  actor_role text;
  saved workflows%rowtype;
begin
  if p_is_valid is not true then raise exception 'cannot publish an invalid workflow'; end if;
  select * into saved from workflows where id = p_workflow_id for update;
  if not found then raise exception 'workflow not found'; end if;
  select p.org_id into workflow_org from projects p where p.id = saved.project_id;
  if workflow_org is null then raise exception 'workflow project not found'; end if;
  select role into actor_role from organization_members
    where org_id = workflow_org and user_id = p_actor_user_id and status = 'active';
  if actor_role is null then raise exception 'actor is not an active organization member'; end if;
  if actor_role not in ('owner','admin') then raise exception 'actor is not authorized to publish workflows'; end if;

  update workflows
    set published_definition = definition,
        published_version = version,
        published_at = now(),
        published_by = p_actor_user_id,
        is_active = true,
        is_valid = true,
        validation_errors = coalesce(p_validation_errors, '[]'::jsonb),
        paused_by_plan = false,
        updated_at = now()
  where id = p_workflow_id
  returning * into saved;
  return saved;
end;
$$;

revoke all on function public.create_workflow_with_version(text, text, text, text, jsonb, boolean, jsonb, uuid, uuid) from public, anon, authenticated;
revoke all on function public.update_workflow_metadata(text, uuid, text, text, boolean) from public, anon, authenticated;
revoke all on function public.save_workflow_revision(text, jsonb, integer, uuid, uuid, boolean, boolean, jsonb, text, text) from public, anon, authenticated;
revoke all on function public.publish_workflow(text, uuid, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.create_workflow_with_version(text, text, text, text, jsonb, boolean, jsonb, uuid, uuid) to service_role;
grant execute on function public.update_workflow_metadata(text, uuid, text, text, boolean) to service_role;
grant execute on function public.save_workflow_revision(text, jsonb, integer, uuid, uuid, boolean, boolean, jsonb, text, text) to service_role;
grant execute on function public.publish_workflow(text, uuid, boolean, jsonb) to service_role;
