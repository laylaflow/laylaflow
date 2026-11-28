import { createMemory, type MemoryActor, type MemoryDeps, type MemoryKind } from './agent-memory'
import type { ToolDef } from './ai-orchestrator'

/**
 * The `propose_memory` tool (Phase 3.4). An agent may SUGGEST a note; it can never
 * save one that takes effect. Every suggestion:
 *  - is written as the calling person's own private note (never organization or
 *    project scope), with source `agent`, so it starts PENDING and is not retrieved
 *    by any run until that person approves it on the Agent Memory page,
 *  - expires on its own (agent memory always does),
 *  - is rejected if it looks like a credential,
 *  - is limited per run and by how many suggestions may be waiting at once, so a
 *    looping or injected model cannot flood the review list.
 * The tool is never lent to delegated sub-agents.
 */

export const PROPOSE_MEMORY_TOOL_NAME = 'propose_memory'
export const MEMORY_PROPOSAL_LIMITS = Object.freeze({ perRun: 3, maxPendingPerUser: 20, maxContentChars: 500 })

export function buildProposeMemoryTool(input: { orgId: string; userId: string; role: MemoryActor['role']; runId: string; deps: MemoryDeps }): ToolDef {
  const { orgId, userId, runId, deps } = input
  // Least privilege: this actor can only write the caller's own user scope.
  const actor: MemoryActor = { orgId, userId, role: input.role, accessibleProjectIds: [] }
  let proposed = 0
  return {
    name: PROPOSE_MEMORY_TOOL_NAME,
    description: 'Suggest a short note to remember for this user in later runs. It is saved as a suggestion only: a person must approve it before any agent can use it. Never include passwords, API keys or secrets.',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', minLength: 1, maxLength: MEMORY_PROPOSAL_LIMITS.maxContentChars, description: 'The note, as a short factual statement.' },
        kind: { type: 'string', enum: ['fact', 'preference', 'procedure'] },
      },
      required: ['content'],
      additionalProperties: false,
    },
    execute: async (args) => {
      if (Object.keys(args).some(key => key !== 'content' && key !== 'kind')) throw new Error('Unsupported fields')
      if (typeof args.content !== 'string' || args.content.length > MEMORY_PROPOSAL_LIMITS.maxContentChars) throw new Error(`content must be a string of at most ${MEMORY_PROPOSAL_LIMITS.maxContentChars} characters`)
      if (args.kind !== undefined && !['fact', 'preference', 'procedure'].includes(String(args.kind))) throw new Error('kind must be fact, preference or procedure')
      if (proposed >= MEMORY_PROPOSAL_LIMITS.perRun) throw new Error(`At most ${MEMORY_PROPOSAL_LIMITS.perRun} suggestions can be made in one run`)
      const now = (deps.now ?? (() => new Date()))().getTime()
      const waiting = (await deps.store.list(orgId, { scopeKeys: [`user:${userId}`], statuses: ['pending'] }))
        .filter(record => record.expiresAt === null || Date.parse(record.expiresAt) > now)
      if (waiting.length >= MEMORY_PROPOSAL_LIMITS.maxPendingPerUser) throw new Error('Too many suggestions are already waiting for approval')
      const result = await createMemory(deps, actor, { scope: { kind: 'user', userId }, content: args.content, kind: (args.kind as MemoryKind | undefined) ?? 'fact', source: 'agent', sourceRunId: runId })
      if (!result.ok) throw new Error(result.message)
      proposed += 1
      return { status: 'pending', id: result.record.id, message: 'Saved as a suggestion. A person must approve it before any agent can use it.' }
    },
  }
}
