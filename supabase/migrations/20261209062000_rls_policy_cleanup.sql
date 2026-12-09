-- 20261209062000_rls_policy_cleanup.sql
-- Keep the profiles policy planner-friendly and make SDK package read/write
-- policy intent explicit without changing publisher authorization.

ALTER POLICY profiles_self ON public.profiles
  USING (id = (SELECT auth.uid()));

ALTER POLICY sdk_node_packages_published_read ON public.sdk_node_packages
  TO anon
  USING (status = 'published');

DROP POLICY sdk_node_packages_publisher ON public.sdk_node_packages;

CREATE POLICY sdk_node_packages_authenticated_read
  ON public.sdk_node_packages
  FOR SELECT
  TO authenticated
  USING (status = 'published' OR public.is_org_member(org_id));

CREATE POLICY sdk_node_packages_publisher_insert
  ON public.sdk_node_packages
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_org_member(org_id));

CREATE POLICY sdk_node_packages_publisher_update
  ON public.sdk_node_packages
  FOR UPDATE
  TO authenticated
  USING (public.is_org_member(org_id))
  WITH CHECK (public.is_org_member(org_id));

CREATE POLICY sdk_node_packages_publisher_delete
  ON public.sdk_node_packages
  FOR DELETE
  TO authenticated
  USING (public.is_org_member(org_id));
