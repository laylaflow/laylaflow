-- Agent memory semantic retrieval. Vectors are service-role only and are
-- invalidated whenever content changes; the application only reads them after
-- organization/scope/status authorization has already been applied.
ALTER TABLE public.agent_memories
  ADD COLUMN IF NOT EXISTS embedding extensions.vector(1536),
  ADD COLUMN IF NOT EXISTS embedding_model text;

ALTER TABLE public.agent_memories
  DROP CONSTRAINT IF EXISTS agent_memories_embedding_pair_valid;
ALTER TABLE public.agent_memories
  ADD CONSTRAINT agent_memories_embedding_pair_valid CHECK (
    (embedding IS NULL AND embedding_model IS NULL)
    OR (
      embedding IS NOT NULL
      AND embedding_model IS NOT NULL
      AND char_length(embedding_model) BETWEEN 1 AND 120
      AND embedding_model !~ '[[:cntrl:]]'
    )
  );

COMMENT ON COLUMN public.agent_memories.embedding IS
  'Optional 1536-dimension semantic vector for the exact active memory content; erased on content change/deletion.';
COMMENT ON COLUMN public.agent_memories.embedding_model IS
  'Embedding model identity; prevents comparing vectors from incompatible model spaces.';
