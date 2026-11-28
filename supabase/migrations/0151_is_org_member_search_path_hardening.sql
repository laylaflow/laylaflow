-- Harden the RLS membership helper without changing its SECURITY DEFINER
-- semantics: table owners must bypass organization_members RLS to avoid policy
-- recursion, but callers must never be able to shadow its relation via pg_temp.
CREATE OR REPLACE FUNCTION public.is_org_member(target_org_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.organization_members AS m
     WHERE m.org_id = target_org_id
       AND m.user_id = auth.uid()
       AND m.status = 'active'
  );
$$;

REVOKE ALL ON FUNCTION public.is_org_member(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_org_member(text)
  TO authenticated, service_role;
