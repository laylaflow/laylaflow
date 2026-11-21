-- Migration 0138: authenticated delivery identity is separate from untrusted provider IDs.
DO $$
DECLARE
  v_rls boolean;
  v_definition text;
BEGIN
  IF to_regclass('public.webhook_deliveries') IS NULL THEN
    RAISE EXCEPTION 'webhook_deliveries table is missing';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='webhook_deliveries' AND column_name='delivery_identity_hash' AND data_type='text')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='webhook_deliveries' AND column_name='provider_delivery_id' AND data_type='text')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='webhook_deliveries' AND column_name='provider_delivery_id_trust' AND data_type='text') THEN
    RAISE EXCEPTION 'Webhook delivery identity columns are incomplete';
  END IF;

  SELECT relrowsecurity INTO v_rls
  FROM pg_class WHERE oid='public.webhook_deliveries'::regclass;
  IF NOT v_rls THEN RAISE EXCEPTION 'webhook_deliveries RLS must remain enabled'; END IF;

  IF has_table_privilege('anon','public.webhook_deliveries','SELECT')
     OR has_table_privilege('authenticated','public.webhook_deliveries','SELECT')
     OR has_table_privilege('authenticated','public.webhook_deliveries','UPDATE') THEN
    RAISE EXCEPTION 'Browser roles must not access webhook delivery identity or payload metadata';
  END IF;

  SELECT pg_get_constraintdef(oid) INTO v_definition
  FROM pg_constraint
  WHERE conrelid='public.webhook_deliveries'::regclass
    AND conname='webhook_deliveries_identity_hash_format';
  IF v_definition IS NULL OR v_definition NOT LIKE '%64%' THEN
    RAISE EXCEPTION 'SHA-256 delivery identity format constraint is missing';
  END IF;

  SELECT pg_get_constraintdef(oid) INTO v_definition
  FROM pg_constraint
  WHERE conrelid='public.webhook_deliveries'::regclass
    AND conname='webhook_deliveries_provider_delivery_id_trust_check';
  IF v_definition IS NULL OR v_definition NOT LIKE '%untrusted%' THEN
    RAISE EXCEPTION 'Provider delivery IDs must remain explicitly untrusted';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname='public' AND indexname='idx_webhook_deliveries_identity_hash'
  ) THEN RAISE EXCEPTION 'Webhook delivery identity lookup index is missing'; END IF;
END $$;
