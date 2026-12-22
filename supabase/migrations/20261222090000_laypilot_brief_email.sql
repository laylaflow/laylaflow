-- LayPilot daily brief email (opt-in).
-- A person can ask for the "needs attention" brief by email. Off by default. At most one email per person per
-- organization per interval; the sweep builds the brief by counting (no model) and sends only counts and a link.
-- Service-role only, like the other notification tables. Removed members are skipped by the claim (it joins the
-- active membership), and the row goes with the user or organization (ON DELETE CASCADE).
--
-- Rollback (nothing else depends on it): DROP FUNCTION public.claim_laypilot_brief_emails(interval, integer);
-- DROP FUNCTION public.release_laypilot_brief_email(text, uuid, timestamptz); DROP TABLE public.laypilot_brief_email;

CREATE TABLE IF NOT EXISTS public.laypilot_brief_email (
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  email_enabled boolean NOT NULL DEFAULT false,
  last_sent_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);
ALTER TABLE public.laypilot_brief_email ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.laypilot_brief_email FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.laypilot_brief_email TO service_role;

-- Claims people who are due, atomically: the claim is the update of last_sent_at, and SKIP LOCKED means two workers
-- never claim the same person. Viewers never get one (they cannot use LayPilot).
CREATE OR REPLACE FUNCTION public.claim_laypilot_brief_emails(p_min_interval interval DEFAULT interval '23 hours', p_limit integer DEFAULT 50)
RETURNS TABLE (org_id text, user_id uuid, email text, previous_sent_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
  RETURN QUERY
  WITH picked AS (
    SELECT s.org_id AS p_org, s.user_id AS p_user, m.email AS p_email, s.last_sent_at AS p_prev
      FROM public.laypilot_brief_email s
      JOIN public.organization_members m ON m.org_id = s.org_id AND m.user_id = s.user_id
     WHERE s.email_enabled
       AND m.status = 'active' AND m.role IN ('owner', 'admin', 'member')
       AND coalesce(m.email, '') <> ''
       AND (s.last_sent_at IS NULL OR s.last_sent_at < now() - p_min_interval)
     ORDER BY s.last_sent_at NULLS FIRST
     LIMIT greatest(1, least(coalesce(p_limit, 50), 200))
       FOR UPDATE OF s SKIP LOCKED
  ), claimed AS (
    UPDATE public.laypilot_brief_email st SET last_sent_at = now(), updated_at = now()
      FROM picked p WHERE st.org_id = p.p_org AND st.user_id = p.p_user
    RETURNING st.org_id AS c_org, st.user_id AS c_user
  )
  SELECT p.p_org, p.p_user, p.p_email, p.p_prev
    FROM picked p JOIN claimed c ON c.c_org = p.p_org AND c.c_user = p.p_user;
END $$;

-- Puts the previous time back when sending failed, so the next sweep tries again.
CREATE OR REPLACE FUNCTION public.release_laypilot_brief_email(p_org_id text, p_user_id uuid, p_previous timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
  UPDATE public.laypilot_brief_email SET last_sent_at = p_previous, updated_at = now() WHERE org_id = p_org_id AND user_id = p_user_id;
END $$;

REVOKE ALL ON FUNCTION public.claim_laypilot_brief_emails(interval, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_laypilot_brief_email(text, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_laypilot_brief_emails(interval, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_laypilot_brief_email(text, uuid, timestamptz) TO service_role;
