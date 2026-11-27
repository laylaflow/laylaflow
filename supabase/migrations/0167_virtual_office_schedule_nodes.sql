ALTER TABLE public.virtual_office_schedules
  ADD COLUMN IF NOT EXISTS node_id text NOT NULL DEFAULT 'legacy';
CREATE UNIQUE INDEX IF NOT EXISTS virtual_office_schedules_workflow_node_idx
  ON public.virtual_office_schedules (workflow_id, node_id);
COMMENT ON COLUMN public.virtual_office_schedules.node_id IS
  'The schedule_trigger node in the independent Virtual Office workflow definition.';
