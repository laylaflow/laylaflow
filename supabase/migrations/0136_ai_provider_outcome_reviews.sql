-- Evidence-backed operator review for ambiguous provider requests.
-- A review closes the admin work queue item but never fabricates usage, price,
-- provider request IDs, or releases the conservative token reservation.
CREATE TABLE IF NOT EXISTS public.ai_provider_outcome_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  run_id text NOT NULL REFERENCES public.ai_budget_reservations(run_id) ON DELETE CASCADE,
  reviewed_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  disposition text NOT NULL CHECK (disposition IN ('confirmed_billed','confirmed_not_billed')),
  evidence_type text NOT NULL CHECK (evidence_type IN ('provider_dashboard','provider_invoice','provider_support_case','other')),
  evidence_reference text NOT NULL CHECK (char_length(evidence_reference) BETWEEN 1 AND 200 AND evidence_reference = btrim(evidence_reference) AND evidence_reference !~ '[[:cntrl:]]'),
  note text NOT NULL CHECK (char_length(note) BETWEEN 10 AND 1000 AND note = btrim(note) AND note !~ '[[:cntrl:]]'),
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, run_id)
);

ALTER TABLE public.ai_provider_outcome_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_provider_outcome_reviews FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ai_provider_outcome_reviews TO service_role;

CREATE OR REPLACE FUNCTION public.reject_ai_provider_outcome_review_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'provider outcome review records are immutable';
END;
$$;

DROP TRIGGER IF EXISTS ai_provider_outcome_reviews_immutable ON public.ai_provider_outcome_reviews;
CREATE TRIGGER ai_provider_outcome_reviews_immutable
  BEFORE UPDATE OR DELETE ON public.ai_provider_outcome_reviews
  FOR EACH ROW EXECUTE FUNCTION public.reject_ai_provider_outcome_review_mutation();
DROP TRIGGER IF EXISTS ai_provider_outcome_reviews_no_truncate ON public.ai_provider_outcome_reviews;
CREATE TRIGGER ai_provider_outcome_reviews_no_truncate
  BEFORE TRUNCATE ON public.ai_provider_outcome_reviews
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_ai_provider_outcome_review_mutation();

CREATE OR REPLACE FUNCTION public.review_ai_provider_outcome(
  p_org_id text,
  p_actor_user_id uuid,
  p_run_id text,
  p_disposition text,
  p_evidence_type text,
  p_evidence_reference text,
  p_note text
)
RETURNS TABLE(review_id uuid, reviewed_at timestamptz, disposition text, idempotent boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_role text;
  v_status text;
  v_outcome text;
  v_review public.ai_provider_outcome_reviews%ROWTYPE;
BEGIN
  IF p_org_id IS NULL OR p_actor_user_id IS NULL OR p_run_id IS NULL OR char_length(p_run_id) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'invalid provider outcome review identity';
  END IF;
  IF p_disposition NOT IN ('confirmed_billed','confirmed_not_billed') THEN
    RAISE EXCEPTION 'invalid provider outcome disposition';
  END IF;
  IF p_evidence_type NOT IN ('provider_dashboard','provider_invoice','provider_support_case','other')
    OR p_evidence_reference IS NULL OR char_length(p_evidence_reference) NOT BETWEEN 1 AND 200
    OR p_evidence_reference <> btrim(p_evidence_reference) OR p_evidence_reference ~ '[[:cntrl:]]'
    OR p_note IS NULL OR char_length(p_note) NOT BETWEEN 10 AND 1000
    OR p_note <> btrim(p_note) OR p_note ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'invalid provider outcome evidence';
  END IF;

  SELECT m.role INTO v_role
  FROM public.organization_members m
  WHERE m.org_id = p_org_id AND m.user_id = p_actor_user_id AND m.status = 'active'
  FOR SHARE;
  IF v_role IS NULL OR v_role NOT IN ('owner','admin') THEN
    RAISE EXCEPTION 'active organization owner or admin required';
  END IF;

  SELECT r.status, r.provider_outcome INTO v_status, v_outcome
  FROM public.ai_budget_reservations r
  WHERE r.org_id = p_org_id AND r.run_id = p_run_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'provider outcome reservation not found'; END IF;
  IF v_status <> 'reserved' OR v_outcome <> 'unknown' THEN
    RAISE EXCEPTION 'provider outcome is no longer reviewable';
  END IF;

  INSERT INTO public.ai_provider_outcome_reviews
    (org_id, run_id, reviewed_by, disposition, evidence_type, evidence_reference, note)
  VALUES
    (p_org_id, p_run_id, p_actor_user_id, p_disposition, p_evidence_type, p_evidence_reference, p_note)
  ON CONFLICT (org_id, run_id) DO NOTHING
  RETURNING * INTO v_review;

  IF NOT FOUND THEN
    SELECT * INTO v_review FROM public.ai_provider_outcome_reviews
    WHERE org_id = p_org_id AND run_id = p_run_id;
    IF v_review.reviewed_by = p_actor_user_id
      AND v_review.disposition = p_disposition
      AND v_review.evidence_type = p_evidence_type
      AND v_review.evidence_reference = p_evidence_reference
      AND v_review.note = p_note THEN
      RETURN QUERY SELECT v_review.id, v_review.reviewed_at, v_review.disposition, true;
      RETURN;
    END IF;
    RAISE EXCEPTION 'provider outcome already has a different immutable review';
  END IF;

  RETURN QUERY SELECT v_review.id, v_review.reviewed_at, v_review.disposition, false;
END;
$$;

REVOKE ALL ON FUNCTION public.review_ai_provider_outcome(text,uuid,text,text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.review_ai_provider_outcome(text,uuid,text,text,text,text,text) TO service_role;

COMMENT ON TABLE public.ai_provider_outcome_reviews IS
  'Immutable owner/admin evidence review of a provider request with an unknown outcome. Reviews do not settle token usage, price a run, or release its conservative reservation.';
