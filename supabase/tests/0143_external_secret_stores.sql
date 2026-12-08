-- Migration 0143: external secret stores — org-scoped bring-your-own-vault
-- for credentials. Verifies the table, the RLS boundary, the unique
-- (org_id, name) index, the credentials table's new external-store
-- columns, the FK on-delete-set-null, and the partial index that
-- accelerates external-store-bound credential lookups.
BEGIN;
DO $$
DECLARE
  v_org text := 'ess-org-' || replace(gen_random_uuid()::text, '-', '');
  v_org_other text := 'ess-other-' || replace(gen_random_uuid()::text, '-', '');
  v_project text := 'ess-project-' || replace(gen_random_uuid()::text, '-', '');
  v_store text := 'ess-store-' || replace(gen_random_uuid()::text, '-', '');
  v_credential text := 'cred-' || replace(gen_random_uuid()::text, '-', '');
  v_member uuid := gen_random_uuid();
  v_count integer;
  v_rls boolean;
BEGIN
  -- The new table must exist.
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema='public' AND table_name='external_secret_stores'
  ) THEN RAISE EXCEPTION 'external_secret_stores table is missing'; END IF;

  -- The provider check constraint must accept exactly the three supported
  -- providers and reject any other value.
  BEGIN
    INSERT INTO external_secret_stores (id, org_id, name, provider)
    VALUES (v_store || '-bad', v_org, 'bad-provider', 'azure_key_vault');
    RAISE EXCEPTION 'provider check accepted an unsupported value';
  EXCEPTION WHEN check_violation THEN
    -- expected
  END;

  -- The credentials table must have the three new columns.
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='credentials' AND column_name='external_store_id'
  ) THEN RAISE EXCEPTION 'credentials.external_store_id is missing'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='credentials' AND column_name='external_secret_path'
  ) THEN RAISE EXCEPTION 'credentials.external_secret_path is missing'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='credentials' AND column_name='external_field_map'
  ) THEN RAISE EXCEPTION 'credentials.external_field_map is missing'; END IF;

  -- Setup: org, project, member.
  INSERT INTO organizations (id, name, slug, plan) VALUES (v_org, 'ESS Org', lower(v_org), 'free');
  INSERT INTO organizations (id, name, slug, plan) VALUES (v_org_other, 'Other Org', lower(v_org_other), 'free');
  INSERT INTO projects (id, name, org_id) VALUES (v_project, 'ESS Project', v_org);
  INSERT INTO auth.users (id) VALUES (v_member);
  INSERT INTO organization_members (id, org_id, user_id, email, role, status)
  VALUES (v_member || 'm', v_org, v_member, 'member@example.com', 'owner', 'active')
  ON CONFLICT DO NOTHING; -- the auth.users signup trigger may already have created an active membership

  -- Create a store in the org.
  INSERT INTO external_secret_stores (id, org_id, name, provider, endpoint_url, encrypted_config, aws_region, status, created_by)
  VALUES (v_store, v_org, 'vault-prod', 'hashicorp_vault', 'https://vault.example.com:8200', 'v1:abcd', '', 'active', v_member);

  -- The unique index on (org_id, name) must reject a duplicate name in the same org.
  BEGIN
    INSERT INTO external_secret_stores (id, org_id, name, provider)
    VALUES (v_store || '-dup', v_org, 'vault-prod', 'hashicorp_vault');
    RAISE EXCEPTION 'unique index on (org_id, name) accepted a duplicate';
  EXCEPTION WHEN unique_violation THEN
    -- expected
  END;

  -- The same name in a different org is allowed.
  INSERT INTO external_secret_stores (id, org_id, name, provider)
  VALUES (v_store || '-other', v_org_other, 'vault-prod', 'hashicorp_vault');

  -- A credential can be bound to the external store.
  INSERT INTO credentials (id, project_id, integration_id, name, auth_type, encrypted_data, external_store_id, external_secret_path)
  VALUES (v_credential, v_project, 'openai', 'vault-bound', 'api_key', '', v_store, 'myapp/prod');

  -- The constraint that requires external_secret_path when external_store_id
  -- is set must reject an empty path.
  BEGIN
    INSERT INTO credentials (id, project_id, integration_id, name, auth_type, encrypted_data, external_store_id, external_secret_path)
    VALUES (v_credential || '-bad', v_project, 'openai', 'bad-path', 'api_key', '', v_store, '');
    RAISE EXCEPTION 'credentials_external_path_required_when_bound accepted an empty path';
  EXCEPTION WHEN check_violation THEN
    -- expected
  END;

  -- The FK on the credentials table must ON DELETE SET NULL when the store is deleted.
  DELETE FROM external_secret_stores WHERE id = v_store;
  SELECT external_store_id INTO v_count FROM credentials WHERE id = v_credential;
  IF v_count IS NOT NULL THEN
    RAISE EXCEPTION 'credentials.external_store_id was not set null on store delete';
  END IF;

  -- The partial index on credentials (external_store_id) where external_store_id IS NOT NULL
  -- must exist (the migration declares it).
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname='public' AND indexname='idx_credentials_external_store'
  ) THEN RAISE EXCEPTION 'idx_credentials_external_store is missing'; END IF;

  -- RLS must be enabled on the new table.
  SELECT relrowsecurity INTO v_rls FROM pg_class WHERE relname='external_secret_stores';
  IF NOT v_rls THEN RAISE EXCEPTION 'RLS is not enabled on external_secret_stores'; END IF;

  -- The public/anon/authenticated roles must NOT have privileges on the table.
  IF has_table_privilege('anon', 'public.external_secret_stores', 'SELECT') THEN
    RAISE EXCEPTION 'anon has SELECT on external_secret_stores';
  END IF;
  IF has_table_privilege('authenticated', 'public.external_secret_stores', 'SELECT') THEN
    RAISE EXCEPTION 'authenticated has SELECT on external_secret_stores';
  END IF;

  RAISE NOTICE 'Migration 0143 contract OK';
END
$$;
COMMIT;
