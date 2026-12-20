-- LayPilot (internal name: jarvis) saved conversations.
--
-- Before this migration the assistant drawer kept the chat in the browser tab only, so closing the
-- page erased it. A conversation now belongs to ONE person in ONE organization:
--   * laypilot_conversations  one row per chat (title, project it was opened in, size, last activity)
--   * laypilot_messages       the turns, in order (seq is unique per conversation)
--
-- What is stored, and what is not:
--   * message text only, with secret-looking values already scrubbed by the server before the insert;
--   * for an assistant turn that proposed an action, a small summary of each proposal (kind and title).
--     The signed confirmation token is NEVER stored: it expires after 10 minutes and works only for the
--     live session, so a reopened conversation shows the card as expired and the person asks again.
--
-- Privacy and retention:
--   * only the service role can touch these tables; the API always filters by organization AND person,
--     so nobody can read another member's conversations (including owners and admins);
--   * deleting the user or the organization removes their conversations (cascade);
--   * removing a member from an organization erases that person's conversations in that organization in
--     the same transaction (trigger below), the same promise 0091 makes for private agent notes;
--   * the application keeps at most 50 conversations per person and organization, and drops ones that were
--     last used more than 90 days ago.
--
-- Rollback: drop trigger laypilot_erase_removed_member on public.organization_members;
--           drop function public.laypilot_erase_removed_member();
--           drop table public.laypilot_messages; drop table public.laypilot_conversations;

CREATE TABLE IF NOT EXISTS public.laypilot_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id text REFERENCES public.projects(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  message_count integer NOT NULL DEFAULT 0 CHECK (message_count BETWEEN 0 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.laypilot_conversations IS
  'Saved LayPilot assistant conversations. One person, one organization. Service role only; the API scopes every query by org_id and user_id.';

CREATE INDEX IF NOT EXISTS laypilot_conversations_owner_recent_idx
  ON public.laypilot_conversations (org_id, user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.laypilot_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.laypilot_conversations(id) ON DELETE CASCADE,
  seq integer NOT NULL CHECK (seq BETWEEN 1 AND 200),
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 8000),
  -- Summaries only: [{"kind": "...", "title": "..."}]. Never a confirmation token.
  proposals jsonb CHECK (
    proposals IS NULL
    OR (jsonb_typeof(proposals) = 'array' AND jsonb_array_length(proposals) <= 5 AND pg_column_size(proposals) <= 4096)
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT laypilot_messages_seq_unique UNIQUE (conversation_id, seq)
);

COMMENT ON TABLE public.laypilot_messages IS
  'Turns of a saved LayPilot conversation, ordered by seq. Text is scrubbed of secret-looking values before insert; proposal summaries never include confirmation tokens.';

ALTER TABLE public.laypilot_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.laypilot_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.laypilot_conversations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.laypilot_messages FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.laypilot_conversations TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.laypilot_messages TO service_role;

-- Removing a member (remove_organization_member deletes the membership row) erases that person's saved
-- conversations in that organization, in the same transaction. Rows in other organizations are untouched.
CREATE OR REPLACE FUNCTION public.laypilot_erase_removed_member()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.laypilot_conversations
  WHERE org_id = OLD.org_id AND user_id = OLD.user_id;
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.laypilot_erase_removed_member() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS laypilot_erase_removed_member ON public.organization_members;
CREATE TRIGGER laypilot_erase_removed_member
  AFTER DELETE ON public.organization_members
  FOR EACH ROW EXECUTE FUNCTION public.laypilot_erase_removed_member();
