-- 0116 — ai_model_ids_valid must not be executable by browser roles (fixes 0062's revoke).
--
-- Migration 0062 revoked the model-validation helper from PUBLIC only, but the
-- Supabase stack's default privileges grant EXECUTE on new functions directly
-- to anon and authenticated, so a PUBLIC-only revoke leaves those roles able
-- to call it. The sibling migrations that guard browser access (0074, 0079)
-- revoke from PUBLIC, anon AND authenticated; 0062's function revoke missed
-- the two browser roles and the 0062 SQL contract asserts the invariant. This
-- migration closes that gap explicitly and idempotently.
REVOKE ALL ON FUNCTION public.ai_model_ids_valid(text[], integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_model_ids_valid(text[], integer) TO service_role;
