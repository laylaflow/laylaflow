-- Third-pass hardening: live membership authorization, atomic workflow revisions,
-- invitation acceptance, and monotonic workflow version history.

create or replace function public.save_workflow_revision(
  p_workflow_id text,
  p_definition jsonb,
  p_version integer,
  p_user_id uuid,
  p_is_active boolean,
  p_is_valid boolean,
  p_validation_errors jsonb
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
  if p_version < 1 then
    raise exception 'workflow version must be positive';
  end if;

  select * into current_workflow
  from workflows
  where id = p_workflow_id
  for update;

  if not found then
    raise exception 'workflow not found';
  end if;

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
      updated_at = now()
  where id = p_workflow_id
  returning * into saved_workflow;

  return saved_workflow;
end;
$$;

revoke all on function public.save_workflow_revision(text, jsonb, integer, uuid, boolean, boolean, jsonb) from public;
revoke all on function public.save_workflow_revision(text, jsonb, integer, uuid, boolean, boolean, jsonb) from anon;
revoke all on function public.save_workflow_revision(text, jsonb, integer, uuid, boolean, boolean, jsonb) from authenticated;
grant execute on function public.save_workflow_revision(text, jsonb, integer, uuid, boolean, boolean, jsonb) to service_role;

-- Replace the signup trigger with invitation-aware bootstrap. An email with a
-- pending invitation joins that organization instead of creating a second org.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  pending_invite organization_members%rowtype;
  org_id text;
  org_name text;
  slug_base text;
  slug_value text;
begin
  select * into pending_invite
  from organization_members
  where lower(email) = lower(coalesce(new.email, ''))
    and status = 'invited'
  order by created_at asc
  limit 1
  for update;

  if found then
    update organization_members
    set user_id = new.id,
        status = 'active',
        updated_at = now()
    where id = pending_invite.id;

    select name into org_name from organizations where id = pending_invite.org_id;

    insert into profiles(id, email, display_name, org_id, role)
    values (
      new.id,
      coalesce(new.email, ''),
      coalesce(new.raw_user_meta_data->>'name', ''),
      pending_invite.org_id,
      pending_invite.role
    )
    on conflict (id) do update
    set email = excluded.email,
        org_id = excluded.org_id,
        role = excluded.role,
        updated_at = now();

    return new;
  end if;

  org_name := coalesce(nullif(trim(new.raw_user_meta_data->>'org_name'), ''), 'My Organization');
  slug_base := left(regexp_replace(lower(org_name), '[^a-z0-9]+', '-', 'g'), 48);
  slug_base := trim(both '-' from slug_base);
  if slug_base = '' then slug_base := 'organization'; end if;
  slug_value := slug_base || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  org_id := 'org-' || replace(gen_random_uuid()::text, '-', '');

  insert into organizations(id, name, slug)
  values (org_id, org_name, slug_value);

  insert into profiles(id, email, display_name, org_id, role)
  values (new.id, coalesce(new.email, ''), coalesce(new.raw_user_meta_data->>'name', ''), org_id, 'owner');

  insert into organization_members(org_id, user_id, email, role, status)
  values (org_id, new.id, coalesce(new.email, ''), 'owner', 'active');

  return new;
end;
$$;
