-- Durable execution state for the independent Virtual Office runtime.
CREATE TABLE IF NOT EXISTS public.virtual_office_runs (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workflow_id text NOT NULL REFERENCES public.virtual_office_workflows(id) ON DELETE CASCADE,
  workflow_version integer NOT NULL CHECK (workflow_version > 0),
  workflow_snapshot jsonb NOT NULL CHECK (jsonb_typeof(workflow_snapshot) = 'object' AND pg_column_size(workflow_snapshot) <= 262144),
  trigger_type text NOT NULL CHECK (trigger_type IN ('manual', 'webhook', 'schedule', 'event')),
  trigger_data jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(trigger_data) = 'object' AND pg_column_size(trigger_data) <= 262144),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting_approval', 'completed', 'failed', 'cancelled', 'outcome_unknown')),
  current_node_id text,
  output jsonb,
  error_code text,
  error_message text,
  idempotency_key text,
  request_hash text,
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  worker_id text,
  lease_token uuid,
  lease_generation bigint NOT NULL DEFAULT 0 CHECK (lease_generation >= 0),
  lease_expires_at timestamptz,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS virtual_office_runs_idempotency_idx
  ON public.virtual_office_runs (org_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS virtual_office_runs_recovery_idx
  ON public.virtual_office_runs (created_at)
  WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS virtual_office_runs_org_created_idx
  ON public.virtual_office_runs (org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.virtual_office_run_steps (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id text NOT NULL REFERENCES public.virtual_office_runs(id) ON DELETE CASCADE,
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  node_id text NOT NULL,
  node_type text NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  status text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'skipped', 'waiting_approval')),
  input jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(input) <= 131072),
  output jsonb CHECK (output IS NULL OR pg_column_size(output) <= 131072),
  error_code text,
  error_message text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, node_id)
);
CREATE INDEX IF NOT EXISTS virtual_office_run_steps_run_idx
  ON public.virtual_office_run_steps (run_id, position);

CREATE TABLE IF NOT EXISTS public.virtual_office_webhooks (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workflow_id text NOT NULL REFERENCES public.virtual_office_workflows(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  is_active boolean NOT NULL DEFAULT true,
  trigger_count bigint NOT NULL DEFAULT 0 CHECK (trigger_count >= 0),
  last_triggered_at timestamptz,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS virtual_office_webhooks_workflow_idx
  ON public.virtual_office_webhooks (org_id, workflow_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.virtual_office_schedules (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workflow_id text NOT NULL REFERENCES public.virtual_office_workflows(id) ON DELETE CASCADE,
  cron_expression text NOT NULL CHECK (char_length(cron_expression) BETWEEN 5 AND 120),
  timezone text NOT NULL CHECK (char_length(timezone) BETWEEN 1 AND 80),
  enabled boolean NOT NULL DEFAULT true,
  next_run_at timestamptz NOT NULL,
  last_run_at timestamptz,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS virtual_office_schedules_due_idx
  ON public.virtual_office_schedules (next_run_at)
  WHERE enabled = true;

CREATE TABLE IF NOT EXISTS public.virtual_office_approvals (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  run_id text NOT NULL REFERENCES public.virtual_office_runs(id) ON DELETE CASCADE,
  node_id text NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  message text NOT NULL DEFAULT '' CHECK (char_length(message) <= 4000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'cancelled')),
  requested_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  resolved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, node_id)
);
CREATE INDEX IF NOT EXISTS virtual_office_approvals_org_status_idx
  ON public.virtual_office_approvals (org_id, status, created_at DESC);

DROP TRIGGER IF EXISTS virtual_office_schedules_set_updated_at ON public.virtual_office_schedules;
CREATE TRIGGER virtual_office_schedules_set_updated_at
  BEFORE UPDATE ON public.virtual_office_schedules
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.virtual_office_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.virtual_office_run_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.virtual_office_webhooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.virtual_office_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.virtual_office_approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.virtual_office_runs, public.virtual_office_run_steps, public.virtual_office_webhooks,
  public.virtual_office_schedules, public.virtual_office_approvals FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.virtual_office_runs, public.virtual_office_run_steps,
  public.virtual_office_webhooks, public.virtual_office_schedules, public.virtual_office_approvals TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.virtual_office_run_steps_id_seq TO service_role;

CREATE OR REPLACE FUNCTION public.claim_virtual_office_run(
  p_run_id text, p_org_id text, p_worker_id text, p_lease_seconds integer DEFAULT 60
) RETURNS SETOF public.virtual_office_runs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_run_id IS NULL OR p_org_id IS NULL OR p_worker_id IS NULL
     OR length(p_worker_id) < 1 OR length(p_worker_id) > 128
     OR p_lease_seconds < 10 OR p_lease_seconds > 300 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  UPDATE public.virtual_office_runs AS run
  SET status = 'running',
      worker_id = p_worker_id,
      lease_token = gen_random_uuid(),
      lease_generation = run.lease_generation + 1,
      lease_expires_at = now() + make_interval(secs => p_lease_seconds),
      attempt = run.attempt + 1,
      started_at = coalesce(run.started_at, now()),
      updated_at = now()
  WHERE run.id = p_run_id
    AND run.org_id = p_org_id
    AND (
      run.status = 'queued'
      OR (run.status = 'running' AND run.lease_expires_at < now())
    )
  RETURNING run.*;
END;
$$;

CREATE OR REPLACE FUNCTION public.heartbeat_virtual_office_run(
  p_run_id text, p_worker_id text, p_lease_token uuid, p_lease_generation bigint,
  p_lease_seconds integer DEFAULT 60
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE changed integer;
BEGIN
  IF p_lease_seconds < 10 OR p_lease_seconds > 300 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
  END IF;
  UPDATE public.virtual_office_runs
  SET lease_expires_at = now() + make_interval(secs => p_lease_seconds), updated_at = now()
  WHERE id = p_run_id AND worker_id = p_worker_id AND lease_token = p_lease_token
    AND lease_generation = p_lease_generation AND status = 'running'
    AND lease_expires_at > now();
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_virtual_office_run(text,text,text,integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.heartbeat_virtual_office_run(text,text,uuid,bigint,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_virtual_office_run(text,text,text,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.heartbeat_virtual_office_run(text,text,uuid,bigint,integer) TO service_role;

COMMENT ON TABLE public.virtual_office_runs IS 'Durable executions for independent Virtual Office workflows; never reuses canvas execution rows.';
COMMENT ON TABLE public.virtual_office_webhooks IS 'Virtual Office-only webhook ingress credentials stored as SHA-256 token hashes.';
