-- Shareable Virtual Office templates.
--
-- A template bundles one office workflow definition together with the AI
-- employee roles and departments it references, so an agency can clone a
-- proven multi-agent office into a new client workspace in one step.
-- Install always creates a DRAFT workflow; nothing is published or run
-- automatically from a template install.

CREATE TABLE IF NOT EXISTS public.virtual_office_templates (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 1000),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND pg_column_size(payload) <= 262144),
  share_token text NOT NULL UNIQUE CHECK (share_token ~ '^[0-9a-f]{32}$'),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS virtual_office_templates_org_idx
  ON public.virtual_office_templates (org_id, created_at DESC);

ALTER TABLE public.virtual_office_templates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.virtual_office_templates FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.virtual_office_templates TO service_role;
