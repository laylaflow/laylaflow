-- Independent workflow key/value data store.
-- Values are isolated by organization + workflow + key. Only the server
-- service role may access the table; browser clients never receive direct
-- table privileges or RLS policies.
CREATE TABLE IF NOT EXISTS public.virtual_office_data_store (
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workflow_id text NOT NULL REFERENCES public.virtual_office_workflows(id) ON DELETE CASCADE,
  store_key text NOT NULL CHECK (char_length(store_key) BETWEEN 1 AND 160),
  value jsonb NOT NULL,
  last_run_id text REFERENCES public.virtual_office_runs(id) ON DELETE SET NULL,
  last_node_id text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, workflow_id, store_key)
);

CREATE INDEX IF NOT EXISTS virtual_office_data_store_workflow_updated_idx
  ON public.virtual_office_data_store (org_id, workflow_id, updated_at DESC);

ALTER TABLE public.virtual_office_data_store ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.virtual_office_data_store FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.virtual_office_data_store TO service_role;

COMMENT ON TABLE public.virtual_office_data_store IS
  'Tenant- and workflow-scoped key/value records written and read by the independent Virtual Office execution runtime.';
