-- Agent memory (Phase 3.4, slice 4b): tenant-scoped notes an agent may be shown
-- on later runs. Rules (authorization, approval of agent-written memory,
-- retention, correction, deletion) live in src/services/agent-memory.ts; the
-- constraints below make the database refuse the states those rules must never
-- produce, even if application code regresses. Server-side only (service_role).

CREATE TABLE IF NOT EXISTS public.agent_memories (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  scope_kind text NOT NULL,
  project_id text REFERENCES public.projects(id) ON DELETE CASCADE,
  -- A user's private memory is erased with the user.
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'fact',
  -- NULL only for a deleted tombstone (text erased).
  content text,
  source text NOT NULL,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  source_run_id text,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  approved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at timestamptz,
  supersedes_id text REFERENCES public.agent_memories(id) ON DELETE SET NULL,
  superseded_by_id text REFERENCES public.agent_memories(id) ON DELETE SET NULL,
  deleted_at timestamptz,
  deleted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  CONSTRAINT agent_memories_scope_kind_valid CHECK (scope_kind IN ('org', 'project', 'user')),
  CONSTRAINT agent_memories_scope_shape CHECK (
    (scope_kind = 'org' AND project_id IS NULL AND user_id IS NULL)
    OR (scope_kind = 'project' AND project_id IS NOT NULL AND user_id IS NULL)
    OR (scope_kind = 'user' AND user_id IS NOT NULL AND project_id IS NULL)
  ),
  CONSTRAINT agent_memories_kind_valid CHECK (kind IN ('fact', 'preference', 'procedure')),
  CONSTRAINT agent_memories_source_valid CHECK (source IN ('user', 'agent', 'import')),
  CONSTRAINT agent_memories_status_valid CHECK (status IN ('pending', 'active', 'superseded', 'deleted')),
  -- Text is erased exactly when the record is deleted, and is bounded otherwise.
  CONSTRAINT agent_memories_content_state CHECK (
    (status = 'deleted' AND content IS NULL)
    OR (status <> 'deleted' AND content IS NOT NULL AND char_length(content) BETWEEN 1 AND 2000)
  ),
  -- Memory not written by a person always expires, and never later than a year.
  CONSTRAINT agent_memories_untrusted_expires CHECK (
    source = 'user'
    OR (expires_at IS NOT NULL AND expires_at <= created_at + interval '366 days')
  ),
  -- Poisoning defence: an agent or import record cannot be active without a recorded approval time
  -- (approved_at, not approved_by: the approver's account may later be deleted).
  CONSTRAINT agent_memories_untrusted_needs_approval CHECK (
    source = 'user' OR status IN ('pending', 'superseded', 'deleted') OR approved_at IS NOT NULL
  ),
  CONSTRAINT agent_memories_pending_unapproved CHECK (status <> 'pending' OR (approved_by IS NULL AND approved_at IS NULL)),
  CONSTRAINT agent_memories_deleted_stamped CHECK (status <> 'deleted' OR deleted_at IS NOT NULL),
  CONSTRAINT agent_memories_not_self_superseding CHECK (supersedes_id IS DISTINCT FROM id AND superseded_by_id IS DISTINCT FROM id)
);

CREATE INDEX IF NOT EXISTS agent_memories_org_scope_status_idx ON public.agent_memories (org_id, scope_kind, status);
CREATE INDEX IF NOT EXISTS agent_memories_org_project_idx ON public.agent_memories (org_id, project_id) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS agent_memories_org_user_idx ON public.agent_memories (org_id, user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS agent_memories_expiry_idx ON public.agent_memories (expires_at) WHERE expires_at IS NOT NULL AND status IN ('pending', 'active', 'superseded');

ALTER TABLE public.agent_memories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agent_memories FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.agent_memories TO service_role;
COMMENT ON TABLE public.agent_memories IS 'Tenant-scoped agent memory. Agent/import-written rows stay pending until a person approves them; deleted rows keep a tombstone with the text erased.';
