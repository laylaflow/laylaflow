-- Independent Virtual Office workflow definitions. These are deliberately separate
-- from public.workflows and never require a canvas workflow or project.
CREATE TABLE IF NOT EXISTS public.virtual_office_workflows (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  definition jsonb NOT NULL DEFAULT '{"nodes":[],"edges":[]}'::jsonb,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  created_by uuid NOT NULL REFERENCES auth.users(id),
  updated_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT virtual_office_workflows_definition_object CHECK (
    jsonb_typeof(definition) = 'object'
    AND jsonb_typeof(definition->'nodes') = 'array'
    AND jsonb_typeof(definition->'edges') = 'array'
    AND pg_column_size(definition) <= 262144
  )
);

CREATE INDEX IF NOT EXISTS virtual_office_workflows_org_updated_idx
  ON public.virtual_office_workflows (org_id, updated_at DESC);

DROP TRIGGER IF EXISTS virtual_office_workflows_set_updated_at ON public.virtual_office_workflows;
CREATE TRIGGER virtual_office_workflows_set_updated_at
  BEFORE UPDATE ON public.virtual_office_workflows
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.virtual_office_workflows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.virtual_office_workflows FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.virtual_office_workflows TO service_role;

COMMENT ON TABLE public.virtual_office_workflows IS
  'Independent Virtual Office node workflows; intentionally separate from canvas workflows.';
