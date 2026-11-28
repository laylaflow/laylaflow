-- v11 data-plane lockdown.
-- The browser never needs direct CRUD against application tables: all mutations
-- and sensitive reads go through the authenticated API, which performs live org
-- membership/role checks before using the service-role client. This migration
-- prevents the public anon/authenticated PostgREST clients from bypassing those
-- checks even when a user knows a valid resource identifier.

do $$
declare
  tbl text;
begin
  for tbl in select unnest(array[
    'organizations','organization_members','profiles','projects','workflows',
    'workflow_versions','executions','node_executions','integrations',
    'credentials','knowledge_base','webhooks','environments','oauth_states',
    'audit_logs','webhook_deliveries','credential_refresh_locks'
  ]) loop
    execute format('revoke all on table %I from public, anon, authenticated', tbl);
  end loop;
exception when undefined_table then
  null;
end $$;

-- Remove any broad data policies left by earlier migrations. Policies may still
-- exist harmlessly when the role has no table privileges, but dropping them
-- makes the intended security model explicit and prevents future grants from
-- accidentally reactivating broad access.
drop policy if exists projects_member on projects;
drop policy if exists workflows_member on workflows;
drop policy if exists workflow_versions_member on workflow_versions;
drop policy if exists executions_member on executions;
drop policy if exists node_executions_member on node_executions;
drop policy if exists credentials_member on credentials;
drop policy if exists knowledge_base_member on knowledge_base;
drop policy if exists webhooks_member on webhooks;
drop policy if exists environments_member on environments;
drop policy if exists oauth_states_owner on oauth_states;
drop policy if exists audit_logs_member_read on audit_logs;
drop policy if exists projects_member_read on projects;
drop policy if exists workflows_member_read on workflows;
drop policy if exists workflow_versions_member_read on workflow_versions;
drop policy if exists executions_member_read on executions;
drop policy if exists node_executions_member_read on node_executions;
drop policy if exists audit_logs_admin_read on audit_logs;

-- Revoke direct client execution of SECURITY DEFINER mutation/operational RPCs.
revoke all on function public.try_acquire_credential_refresh_lock(text, uuid, integer) from public, anon, authenticated;
revoke all on function public.release_credential_refresh_lock(text, uuid) from public, anon, authenticated;
revoke all on function public.consume_oauth_state(text) from public, anon, authenticated;
revoke all on function public.activate_existing_organization_member(text, uuid, text, text) from public, anon, authenticated;
revoke all on function public.claim_execution(text, uuid, integer) from public, anon, authenticated;
revoke all on function public.heartbeat_execution(text, uuid) from public, anon, authenticated;
revoke all on function public.release_execution_lease(text, uuid) from public, anon, authenticated;
revoke all on function public.create_workflow_with_version(text, text, text, text, jsonb, boolean, jsonb, uuid, uuid) from public, anon, authenticated;
revoke all on function public.update_workflow_metadata(text, uuid, text, text, boolean) from public, anon, authenticated;
revoke all on function public.save_workflow_revision(text, jsonb, integer, uuid, uuid, boolean, boolean, jsonb, text, text) from public, anon, authenticated;
revoke all on function public.increment_webhook_trigger(text) from public, anon, authenticated;
revoke all on function public.reserve_webhook_delivery(text, text, text) from public, anon, authenticated;
revoke all on function public.finish_webhook_delivery(text, text, text) from public, anon, authenticated;
revoke all on function public.release_webhook_delivery(text, text) from public, anon, authenticated;
revoke all on function public.cleanup_webhook_deliveries(interval) from public, anon, authenticated;
revoke all on function public.attach_webhook_delivery(text, text, text) from public, anon, authenticated;
revoke all on function public.checkpoint_node_success(text, text, uuid, jsonb, jsonb, integer) from public, anon, authenticated;
revoke all on function public.fail_node_and_execution(text, text, uuid, jsonb, jsonb, integer, jsonb) from public, anon, authenticated;
revoke all on function public.update_organization_member_role(text, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.remove_organization_member(text, uuid, uuid) from public, anon, authenticated;

grant execute on function public.try_acquire_credential_refresh_lock(text, uuid, integer) to service_role;
grant execute on function public.release_credential_refresh_lock(text, uuid) to service_role;
grant execute on function public.consume_oauth_state(text) to service_role;
grant execute on function public.activate_existing_organization_member(text, uuid, text, text) to service_role;
grant execute on function public.claim_execution(text, uuid, integer) to service_role;
grant execute on function public.heartbeat_execution(text, uuid) to service_role;
grant execute on function public.release_execution_lease(text, uuid) to service_role;
grant execute on function public.create_workflow_with_version(text, text, text, text, jsonb, boolean, jsonb, uuid, uuid) to service_role;
grant execute on function public.update_workflow_metadata(text, uuid, text, text, boolean) to service_role;
grant execute on function public.save_workflow_revision(text, jsonb, integer, uuid, uuid, boolean, boolean, jsonb, text, text) to service_role;
grant execute on function public.increment_webhook_trigger(text) to service_role;
grant execute on function public.reserve_webhook_delivery(text, text, text) to service_role;
grant execute on function public.finish_webhook_delivery(text, text, text) to service_role;
grant execute on function public.release_webhook_delivery(text, text) to service_role;
grant execute on function public.cleanup_webhook_deliveries(interval) to service_role;
grant execute on function public.attach_webhook_delivery(text, text, text) to service_role;
grant execute on function public.checkpoint_node_success(text, text, uuid, jsonb, jsonb, integer) to service_role;
grant execute on function public.fail_node_and_execution(text, text, uuid, jsonb, jsonb, integer, jsonb) to service_role;
grant execute on function public.update_organization_member_role(text, uuid, uuid, text) to service_role;
grant execute on function public.remove_organization_member(text, uuid, uuid) to service_role;

-- RLS helper required by the remaining policy definitions in the base schema.
-- It reveals only a boolean membership result and does not expose row data.
revoke all on function public.is_org_member(text) from public, anon, authenticated;
grant execute on function public.is_org_member(text) to authenticated;

-- The knowledge-base match function is intentionally callable by authenticated
-- users. It independently verifies project membership before returning content.
grant execute on function public.match_knowledge_base(text, extensions.vector(1536), integer, real) to authenticated;
