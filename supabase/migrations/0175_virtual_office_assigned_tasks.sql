-- Human assignment tasks produced by the independent Virtual Office runtime.
-- One task per workflow-run/node keeps retries idempotent and task ownership tenant-scoped.
CREATE TABLE IF NOT EXISTS public.virtual_office_tasks (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workflow_id text NOT NULL REFERENCES public.virtual_office_workflows(id) ON DELETE CASCADE,
  run_id text NOT NULL REFERENCES public.virtual_office_runs(id) ON DELETE CASCADE,
  node_id text NOT NULL,
  assignee_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 8000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'completed', 'cancelled')),
  result text CHECK (result IS NULL OR char_length(result) <= 8000),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, node_id)
);

CREATE INDEX IF NOT EXISTS virtual_office_tasks_assignee_idx
  ON public.virtual_office_tasks (org_id, assignee_user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS virtual_office_tasks_workflow_idx
  ON public.virtual_office_tasks (org_id, workflow_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.touch_virtual_office_task_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS virtual_office_tasks_set_updated_at ON public.virtual_office_tasks;
CREATE TRIGGER virtual_office_tasks_set_updated_at
  BEFORE UPDATE ON public.virtual_office_tasks
  FOR EACH ROW EXECUTE FUNCTION public.touch_virtual_office_task_updated_at();

ALTER TABLE public.virtual_office_tasks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.virtual_office_tasks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.virtual_office_tasks TO service_role;

COMMENT ON TABLE public.virtual_office_tasks IS
  'Durable human assignments created by Office assignment nodes. Tasks are isolated to their organization and owning user.';
