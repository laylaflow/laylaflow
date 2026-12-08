-- Office runs keep their working data: the trigger payload and each step's output.
-- Real app actions need it (a message body or a record id comes from the incoming
-- request or an earlier step), and a run that pauses for approval must resume with it.
ALTER TABLE public.virtual_office_runs
  ADD COLUMN IF NOT EXISTS context jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(context) = 'object' AND pg_column_size(context) <= 262144);
