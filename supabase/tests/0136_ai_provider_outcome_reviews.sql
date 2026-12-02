-- Evidence reviews are append-only, organization-scoped and never settle
-- or release the underlying conservative token reservation.
DO $$
DECLARE
  v_org text := 'provider-review-' || replace(gen_random_uuid()::text, '-', '');
  v_run text := 'review-' || replace(gen_random_uuid()::text, '-', '');
  v_review uuid;
  v_rejected boolean := false;
BEGIN
  INSERT INTO public.organizations(id,name,slug) VALUES(v_org,'Provider review test',v_org);
  INSERT INTO public.ai_budget_reservations(run_id,org_id,reserved_tokens,status,provider_outcome,provider_outcome_unknown_at)
    VALUES(v_run,v_org,120,'reserved','unknown',now());

  BEGIN
    PERFORM * FROM public.review_ai_provider_outcome(
      v_org, gen_random_uuid(), v_run, 'confirmed_not_billed',
      'provider_dashboard', 'dashboard-export-2026-11-20',
      'Provider dashboard confirms no billable request for this run.'
    );
  EXCEPTION WHEN raise_exception THEN
    v_rejected := SQLERRM = 'active organization owner or admin required';
  END;
  IF NOT v_rejected THEN RAISE EXCEPTION 'non-member must not review provider outcomes'; END IF;
  IF EXISTS (SELECT 1 FROM public.ai_provider_outcome_reviews WHERE org_id=v_org AND run_id=v_run) THEN
    RAISE EXCEPTION 'rejected review must not persist evidence';
  END IF;

  INSERT INTO public.ai_provider_outcome_reviews
    (org_id,run_id,reviewed_by,disposition,evidence_type,evidence_reference,note)
  SELECT v_org,v_run,u.id,'confirmed_not_billed','provider_dashboard',
    'dashboard-export-2026-11-20','Provider dashboard confirms no billable request for this run.'
  FROM auth.users u LIMIT 1
  RETURNING id INTO v_review;

  IF v_review IS NULL THEN
    -- A disposable database may not have a user fixture. The authorization
    -- denial above still exercises the function boundary in that case.
    RAISE NOTICE 'No auth user fixture; immutable-row checks are covered by a direct fixture in runtime tests';
  ELSE
    v_rejected := false;
    BEGIN
      UPDATE public.ai_provider_outcome_reviews SET note='tampered' WHERE id=v_review;
    EXCEPTION WHEN raise_exception THEN v_rejected := SQLERRM = 'provider outcome review records are immutable';
    END;
    IF NOT v_rejected THEN RAISE EXCEPTION 'review rows must reject mutation'; END IF;
  END IF;

  IF has_table_privilege('authenticated','public.ai_provider_outcome_reviews','SELECT')
     OR has_table_privilege('anon','public.ai_provider_outcome_reviews','SELECT') THEN
    RAISE EXCEPTION 'browser roles must not read provider outcome evidence directly';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ai_budget_reservations
    WHERE org_id=v_org AND run_id=v_run AND status='reserved' AND provider_outcome='unknown'
  ) THEN RAISE EXCEPTION 'reviewing evidence must never release or rewrite the budget reservation'; END IF;

  DELETE FROM public.ai_budget_reservations WHERE org_id=v_org;
  -- The test organisation is left in place on purpose: when a review row was created it is append-only, and
  -- deleting the organisation would cascade a DELETE into it, which the immutability trigger correctly refuses.
  -- The organisation id is random, and this runs against a disposable database.
  IF v_review IS NULL THEN
    DELETE FROM public.organizations WHERE id=v_org;
  END IF;
END $$;
