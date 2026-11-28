-- Preserve an explicit operator-visible state for provider calls that timed
-- out without a provider acknowledgement. Such reservations must not be
-- automatically released or mistaken for normal in-flight work.
ALTER TABLE public.ai_budget_reservations
  ADD COLUMN IF NOT EXISTS provider_outcome text NOT NULL DEFAULT 'known',
  ADD COLUMN IF NOT EXISTS provider_outcome_unknown_at timestamptz;

ALTER TABLE public.ai_budget_reservations
  DROP CONSTRAINT IF EXISTS ai_budget_provider_outcome_state_valid;
ALTER TABLE public.ai_budget_reservations
  ADD CONSTRAINT ai_budget_provider_outcome_state_valid CHECK (
    (provider_outcome = 'known' AND provider_outcome_unknown_at IS NULL)
    OR (provider_outcome = 'unknown' AND provider_outcome_unknown_at IS NOT NULL)
  );

CREATE INDEX IF NOT EXISTS ai_budget_provider_outcome_unknown_idx
  ON public.ai_budget_reservations(org_id, created_at DESC)
  WHERE status = 'reserved' AND provider_outcome = 'unknown';

COMMENT ON COLUMN public.ai_budget_reservations.provider_outcome IS
  'Known or unknown provider-side outcome. Unknown reservations stay held until an operator checks provider billing evidence.';
COMMENT ON COLUMN public.ai_budget_reservations.provider_outcome_unknown_at IS
  'Time the provider request lost its response before a provider acknowledgement was received.';
