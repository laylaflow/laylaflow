import { retrieveMemories, MEMORY_LIMITS, type MemoryActor, type MemoryDeps, type RetrievedMemory } from './agent-memory'
import { loadAgentSettings, type AgentSettings } from './agent-settings'
import { SupabaseMemoryStore } from './agent-memory-supabase-store'
import { normalizeMemoryRecall } from '@/lib/sub-nodes'
import logger from '@/lib/logger'

/**
 * Recall for a Memory sub-node on a workflow's AI step. It reads the same governed notes as the agent
 * (src/services/agent-memory.ts) and is stricter than the agent in three ways:
 *  - read-only: a workflow run never creates, changes or deletes a note;
 *  - no private notes: a workflow run is not one person's chat (it may be a webhook with nobody signed in), so only
 *    organization notes and notes of the project the workflow belongs to can be recalled;
 *  - off unless the organization switched agent memory on, and a run that asked for memory is refused, not silently
 *    run without it, when memory cannot be read.
 */
export type WorkflowRecall =
  | { ok: true; entries: RetrievedMemory[]; context: { retrieved_memory: unknown[] }; systemNote: string }
  | { ok: false; code: 'AGENT_MEMORY_DISABLED' | 'MEMORY_UNAVAILABLE' | 'MEMORY_CONTEXT_REQUIRED'; message: string }

/** Not a real person: the user scope key built from it matches no stored note. */
const WORKFLOW_ACTOR_ID = 'workflow-run'

export interface WorkflowRecallInput {
  orgId?: string
  projectId?: string
  query: string
  /** The node's recall settings (anything unexpected falls back to safe defaults). */
  settings: unknown
  deps?: MemoryDeps
  loadSettings?: (orgId: string) => Promise<AgentSettings>
}

export async function recallForWorkflowStep(input: WorkflowRecallInput): Promise<WorkflowRecall> {
  if (!input.orgId) return { ok: false, code: 'MEMORY_CONTEXT_REQUIRED', message: 'Memory needs organization context to run' }
  const settings = normalizeMemoryRecall(input.settings)
  try {
    const agent = await (input.loadSettings ?? loadAgentSettings)(input.orgId)
    if (!agent.memoryEnabled) return { ok: false, code: 'AGENT_MEMORY_DISABLED', message: 'Agent memory is not enabled for this organization. Turn it on in Settings, Agent memory, or unplug the Memory node.' }
    const actor: MemoryActor = { orgId: input.orgId, userId: WORKFLOW_ACTOR_ID, role: 'member', accessibleProjectIds: input.projectId ? [input.projectId] : [] }
    const retrieved = await retrieveMemories(input.deps ?? { store: new SupabaseMemoryStore() }, actor, { query: input.query, limit: Math.min(settings.limit, MEMORY_LIMITS.maxRetrieveLimit) })
    // Whatever the store returned, keep only what this node is allowed to use.
    const entries = retrieved.entries.filter(entry => (
      (entry.scope.kind === 'org' && settings.scopes !== 'project')
      || (entry.scope.kind === 'project' && settings.scopes !== 'org' && entry.scope.projectId === input.projectId)
    ))
    return { ok: true, entries, context: { retrieved_memory: retrieved.context.retrieved_memory.filter(item => entries.some(entry => entry.id === item.id)) }, systemNote: retrieved.systemNote }
  } catch (error) {
    logger.error({ orgId: input.orgId, error }, 'Memory recall failed for a workflow step')
    return { ok: false, code: 'MEMORY_UNAVAILABLE', message: 'Agent memory is temporarily unavailable' }
  }
}
