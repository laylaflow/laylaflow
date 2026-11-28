-- Migration 0137: service-only, hashed, one-time MFA recovery codes.
DO $$
DECLARE
  v_rls boolean;
  v_delete_action "char";
BEGIN
  IF to_regclass('public.mfa_recovery_codes') IS NULL THEN
    RAISE EXCEPTION 'mfa_recovery_codes table is missing';
  END IF;

  SELECT relrowsecurity INTO v_rls
  FROM pg_class WHERE oid = 'public.mfa_recovery_codes'::regclass;
  IF NOT v_rls THEN RAISE EXCEPTION 'MFA recovery codes must have RLS enabled'; END IF;

  IF has_table_privilege('anon','public.mfa_recovery_codes','SELECT')
     OR has_table_privilege('anon','public.mfa_recovery_codes','INSERT')
     OR has_table_privilege('authenticated','public.mfa_recovery_codes','SELECT')
     OR has_table_privilege('authenticated','public.mfa_recovery_codes','INSERT')
     OR has_table_privilege('authenticated','public.mfa_recovery_codes','UPDATE')
     OR has_table_privilege('authenticated','public.mfa_recovery_codes','DELETE') THEN
    RAISE EXCEPTION 'Browser roles must not access MFA recovery codes';
  END IF;

  IF NOT has_table_privilege('service_role','public.mfa_recovery_codes','SELECT')
     OR NOT has_table_privilege('service_role','public.mfa_recovery_codes','INSERT')
     OR NOT has_table_privilege('service_role','public.mfa_recovery_codes','UPDATE')
     OR NOT has_table_privilege('service_role','public.mfa_recovery_codes','DELETE') THEN
    RAISE EXCEPTION 'service_role must retain recovery-code CRUD access';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.mfa_recovery_codes'::regclass
      AND contype='u'
      AND pg_get_constraintdef(oid) LIKE '%(user_id, code_hash)%'
  ) THEN RAISE EXCEPTION 'Recovery codes must be unique per user and hash'; END IF;

  SELECT c.confdeltype INTO v_delete_action
  FROM pg_constraint c
  WHERE c.conrelid='public.mfa_recovery_codes'::regclass
    AND c.contype='f'
    AND c.confrelid='auth.users'::regclass;
  IF v_delete_action IS DISTINCT FROM 'c' THEN
    RAISE EXCEPTION 'Deleting an auth user must cascade-delete recovery codes';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname='public' AND indexname='mfa_recovery_codes_user_idx'
  ) THEN RAISE EXCEPTION 'Active recovery-code lookup index is missing'; END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='mfa_recovery_codes'
      AND column_name IN ('code','recovery_code','plaintext_code')
  ) THEN RAISE EXCEPTION 'Plaintext recovery-code storage is forbidden'; END IF;
END $$;
