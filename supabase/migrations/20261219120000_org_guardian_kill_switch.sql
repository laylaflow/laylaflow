-- Guardian kill switch — the automatic trip behind the org's execution_enabled
-- emergency flag (the manual switch already lives in organizations.settings.
-- feature_flags and is enforced in startExecution). Two trip conditions close
-- the D2 gap: a cost spike (AI spend in a short window over a ceiling) and an
-- error burst (too many failed/timeout executions in a short window).
--
-- The table is an AUDIT LEDGER of trips, not a control store: the switch
-- itself stays in organizations.settings.feature_flags, so tripping reuses the
-- existing kill-switch enforcement path and re-enabling stays a deliberate,
-- logged human action. One ACTIVE trip per (org, trigger) is enforced by a
-- partial unique index, so two workers racing a spike can never send two
-- notifications. Manual re-enable (feature-flags POST with execution_enabled
-- true) resolves the org's active trips — a human decision always wins over
-- the guard, and the resolution is recorded here with the actor's id.
--
-- Rollback: drop table public.org_guardian_trips;

CREATE TABLE IF NOT EXISTS public.org_guardian_trips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  trigger_type text NOT NULL CHECK (trigger_type IN ('cost_spike', 'error_burst')),
  observed_value bigint NOT NULL CHECK (observed_value >= 0),
  threshold_value bigint NOT NULL CHECK (threshold_value > 0),
  window_minutes integer NOT NULL CHECK (window_minutes BETWEEN 1 AND 1440),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'resolved')),
  tripped_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  note text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 1000),
  CONSTRAINT org_guardian_trips_resolution_complete
    CHECK ((status = 'active' AND resolved_at IS NULL AND resolved_by IS NULL)
        OR (status = 'resolved' AND resolved_at IS NOT NULL))
);

COMMENT ON TABLE public.org_guardian_trips IS
  'Audit ledger of automatic guardian kill-switch trips (cost spike, error burst) and their manual resolutions.';

-- One active trip per (org, trigger): racing workers cannot double-notify.
CREATE UNIQUE INDEX IF NOT EXISTS org_guardian_trips_active_unique
  ON public.org_guardian_trips (org_id, trigger_type)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS org_guardian_trips_org_status_idx
  ON public.org_guardian_trips (org_id, status, tripped_at);

ALTER TABLE public.org_guardian_trips ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.org_guardian_trips FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.org_guardian_trips TO service_role;
