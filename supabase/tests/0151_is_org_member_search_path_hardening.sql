-- Migration 0151 and 20261209070000: the private SECURITY DEFINER RLS helper
-- must not trust caller temp objects and must not be exposed as a PostgREST RPC.
DO $$
DECLARE
  v_oid oid := 'private.is_org_member(text)'::regprocedure;
  v_is_definer boolean;
  v_settings text[];
  v_definition text;
BEGIN
  SELECT prosecdef, proconfig, pg_get_functiondef(oid)
    INTO v_is_definer, v_settings, v_definition
    FROM pg_proc
   WHERE oid = v_oid;

  IF NOT v_is_definer THEN
    RAISE EXCEPTION 'private.is_org_member must remain SECURITY DEFINER for RLS evaluation';
  END IF;

  IF NOT ('search_path=pg_catalog, public, pg_temp' = ANY(COALESCE(v_settings, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'private.is_org_member search_path is not pinned: %', v_settings;
  END IF;

  IF position('public.organization_members' in v_definition) = 0 THEN
    RAISE EXCEPTION 'private.is_org_member must schema-qualify organization_members';
  END IF;

  IF to_regprocedure('public.is_org_member(text)') IS NOT NULL THEN
    RAISE EXCEPTION 'public.is_org_member must not remain exposed';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_policy AS p
     WHERE (
       coalesce(pg_get_expr(p.polqual, p.polrelid), '') LIKE '%is_org_member(%'
       AND coalesce(pg_get_expr(p.polqual, p.polrelid), '') NOT LIKE '%private.is_org_member(%'
     ) OR (
       coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') LIKE '%is_org_member(%'
       AND coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') NOT LIKE '%private.is_org_member(%'
     )
  ) THEN
    RAISE EXCEPTION 'an RLS policy still references the public membership helper';
  END IF;

  IF has_function_privilege('anon', v_oid, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'private.is_org_member grants must remain authenticated/service_role only';
  END IF;
END $$;

-- Adversarial shadowing check: an authenticated caller creates a temp relation
-- with a forged membership row. The definer function must still consult public.
BEGIN;
CREATE TEMP TABLE organization_members (
  org_id text NOT NULL,
  user_id uuid NOT NULL,
  status text NOT NULL
);
INSERT INTO pg_temp.organization_members(org_id, user_id, status)
VALUES (
  'shadow-org-' || replace(gen_random_uuid()::text, '-', ''),
  gen_random_uuid(),
  'active'
);
GRANT SELECT ON pg_temp.organization_members TO authenticated;

DO $$
DECLARE
  v_org text;
  v_user uuid;
BEGIN
  SELECT org_id, user_id INTO v_org, v_user FROM pg_temp.organization_members LIMIT 1;
  PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('app.test_org', v_org, true);
END $$;

SET LOCAL ROLE authenticated;
DO $$
BEGIN
  IF private.is_org_member(current_setting('app.test_org', true)) THEN
    RAISE EXCEPTION 'private.is_org_member trusted a caller-controlled temporary membership table';
  END IF;
END $$;
RESET ROLE;
ROLLBACK;
