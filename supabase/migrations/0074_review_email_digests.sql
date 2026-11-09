-- Email digests for reviewers (owners and admins) when MCP requests or workflow approvals are
-- waiting. At most one email per reviewer per interval, only when something NEW is waiting, never
-- for items the reviewer queued themselves (unless they are the only reviewer). The email carries
-- counts only. Opt-out is per person and per organization; default is on.
CREATE TABLE IF NOT EXISTS public.review_notification_state (
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  email_enabled boolean NOT NULL DEFAULT true,
  last_notified_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);
ALTER TABLE public.review_notification_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.review_notification_state FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.review_notification_state TO service_role;

-- Claims digests atomically (safe with several workers): the claim itself is the upsert, so two
-- workers can never both send for the same person and interval.
CREATE OR REPLACE FUNCTION public.claim_review_digests(p_min_interval interval DEFAULT interval '1 hour', p_limit integer DEFAULT 50)
RETURNS TABLE (org_id text, user_id uuid, email text, item_count integer, previous_notified_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
  cand record;
  prev timestamptz;
  claimed boolean;
  n integer := 0;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
  FOR cand IN
    SELECT m.org_id AS c_org, m.user_id AS c_user, m.email AS c_email,
           (SELECT count(*) FROM public.mcp_tool_call_requests r
             WHERE r.org_id = m.org_id AND r.status = 'pending' AND r.expires_at > now()
               AND (r.requested_by IS DISTINCT FROM m.user_id OR NOT other.exists_other))
         + (SELECT count(*) FROM public.human_approvals a
             WHERE a.org_id = m.org_id AND a.status = 'pending' AND (a.expires_at IS NULL OR a.expires_at > now())
               AND (a.requested_by IS DISTINCT FROM m.user_id OR NOT other.exists_other)) AS total,
           (SELECT max(t) FROM (
              SELECT max(r.created_at) AS t FROM public.mcp_tool_call_requests r
               WHERE r.org_id = m.org_id AND r.status = 'pending' AND r.expires_at > now() AND (r.requested_by IS DISTINCT FROM m.user_id OR NOT other.exists_other)
              UNION ALL
              SELECT max(a.created_at) FROM public.human_approvals a
               WHERE a.org_id = m.org_id AND a.status = 'pending' AND (a.expires_at IS NULL OR a.expires_at > now()) AND (a.requested_by IS DISTINCT FROM m.user_id OR NOT other.exists_other)
            ) x) AS newest
    FROM public.organization_members m
    CROSS JOIN LATERAL (
      SELECT EXISTS (SELECT 1 FROM public.organization_members o WHERE o.org_id = m.org_id AND o.status = 'active' AND o.role IN ('owner', 'admin') AND o.user_id IS NOT NULL AND o.user_id <> m.user_id) AS exists_other
    ) other
    LEFT JOIN public.review_notification_state s ON s.org_id = m.org_id AND s.user_id = m.user_id
    WHERE m.status = 'active' AND m.role IN ('owner', 'admin') AND m.user_id IS NOT NULL
      AND coalesce(m.email, '') <> '' AND coalesce(s.email_enabled, true)
      AND (s.last_notified_at IS NULL OR s.last_notified_at < now() - p_min_interval)
    ORDER BY s.last_notified_at NULLS FIRST
    LIMIT 1000
  LOOP
    CONTINUE WHEN cand.total = 0;
    -- Only when something is NEW since the last email (or there was never one).
    SELECT s.last_notified_at INTO prev FROM public.review_notification_state s WHERE s.org_id = cand.c_org AND s.user_id = cand.c_user;
    CONTINUE WHEN prev IS NOT NULL AND cand.newest IS NOT NULL AND cand.newest <= prev;

    INSERT INTO public.review_notification_state AS st (org_id, user_id, last_notified_at)
    VALUES (cand.c_org, cand.c_user, now())
    ON CONFLICT (org_id, user_id) DO UPDATE SET last_notified_at = now(), updated_at = now()
      WHERE st.last_notified_at IS NULL OR st.last_notified_at < now() - p_min_interval
    RETURNING true INTO claimed;
    IF claimed IS TRUE THEN
      org_id := cand.c_org; user_id := cand.c_user; email := cand.c_email; item_count := cand.total::integer; previous_notified_at := prev;
      RETURN NEXT;
      claimed := NULL;
      n := n + 1;
      EXIT WHEN n >= greatest(1, least(coalesce(p_limit, 50), 200));
    END IF;
  END LOOP;
END $$;

-- Puts the previous time back when sending failed, so the next sweep tries again.
CREATE OR REPLACE FUNCTION public.release_review_digest(p_org_id text, p_user_id uuid, p_previous timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
  UPDATE public.review_notification_state SET last_notified_at = p_previous, updated_at = now() WHERE org_id = p_org_id AND user_id = p_user_id;
END $$;

REVOKE ALL ON FUNCTION public.claim_review_digests(interval, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_review_digest(text, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_review_digests(interval, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_review_digest(text, uuid, timestamptz) TO service_role;
