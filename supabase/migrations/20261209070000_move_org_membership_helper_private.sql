-- 20261209070000_move_org_membership_helper_private.sql
-- Keep the SECURITY DEFINER membership predicate available to RLS while
-- removing it from PostgREST's exposed public schema.

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;

CREATE OR REPLACE FUNCTION private.is_org_member(target_org_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.organization_members AS m
     WHERE m.org_id = target_org_id
       AND m.user_id = auth.uid()
       AND m.status = 'active'
  );
$function$;

REVOKE ALL ON FUNCTION private.is_org_member(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.is_org_member(text)
  TO authenticated, service_role;

DO $migration$
DECLARE
  v_policy record;
  v_roles text;
  v_using text;
  v_check text;
  v_statement text;
BEGIN
  FOR v_policy IN
    SELECT
      p.polname,
      p.polroles,
      n.nspname,
      c.relname,
      pg_get_expr(p.polqual, p.polrelid) AS using_expression,
      pg_get_expr(p.polwithcheck, p.polrelid) AS check_expression
    FROM pg_policy AS p
    JOIN pg_class AS c ON c.oid = p.polrelid
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND (
        coalesce(pg_get_expr(p.polqual, p.polrelid), '') LIKE '%is_org_member(%'
        OR coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') LIKE '%is_org_member(%'
      )
  LOOP
    SELECT string_agg(
      CASE WHEN role_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(role_oid)) END,
      ', ' ORDER BY role_oid
    )
    INTO v_roles
    FROM unnest(v_policy.polroles) AS roles(role_oid);

    v_using := CASE
      WHEN v_policy.using_expression IS NULL THEN NULL
      ELSE replace(v_policy.using_expression, 'is_org_member(', 'private.is_org_member(')
    END;
    v_check := CASE
      WHEN v_policy.check_expression IS NULL THEN NULL
      ELSE replace(v_policy.check_expression, 'is_org_member(', 'private.is_org_member(')
    END;

    v_statement := format(
      'ALTER POLICY %I ON %I.%I TO %s',
      v_policy.polname, v_policy.nspname, v_policy.relname, v_roles
    );
    IF v_using IS NOT NULL THEN
      v_statement := v_statement || format(' USING (%s)', v_using);
    END IF;
    IF v_check IS NOT NULL THEN
      v_statement := v_statement || format(' WITH CHECK (%s)', v_check);
    END IF;

    EXECUTE v_statement;
  END LOOP;
END;
$migration$;

-- All RLS expressions now call private.is_org_member. Remove the public RPC
-- rather than leaving a second callable SECURITY DEFINER surface.
DROP FUNCTION public.is_org_member(text);
