-- These five RLS-protected internal tables have no user policies and are
-- accessed by trusted server-side code only. Remove unnecessary Data API
-- table privileges from browser roles; service_role remains unaffected.
REVOKE ALL ON TABLE
  public.data_store_rows,
  public.data_stores,
  public.gdpr_erasure_log,
  public.git_sync_connections,
  public.git_sync_runs
FROM anon, authenticated;
