-- Office run controls: a pause-all switch and a per-workflow concurrency cap.
--
-- runs_paused_at: when set, no new office runs are accepted (manual, webhook,
-- schedule, RSS). Runs already in flight finish normally; owners resume by
-- clearing it. max_concurrent_runs_per_workflow bounds queued + running runs of
-- one workflow so a webhook flood or a bad schedule cannot starve the office.

ALTER TABLE public.virtual_offices
  ADD COLUMN IF NOT EXISTS runs_paused_at timestamptz,
  ADD COLUMN IF NOT EXISTS runs_paused_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS max_concurrent_runs_per_workflow integer NOT NULL DEFAULT 5
    CHECK (max_concurrent_runs_per_workflow BETWEEN 1 AND 50);

CREATE INDEX IF NOT EXISTS virtual_office_runs_workflow_active_idx
  ON public.virtual_office_runs (org_id, workflow_id)
  WHERE status IN ('queued', 'running');
