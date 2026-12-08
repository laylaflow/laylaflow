// ===== Virtual Office — save a reviewer's lesson as a pending note (server) =====
// Never changes a decision: a failure here is reported to the reviewer and the decision stands.

import logger from '@/lib/logger'
import { createMemory } from '@/services/agent-memory'
import { SupabaseMemoryStore } from '@/services/agent-memory-supabase-store'
import { loadAgentSettings } from '@/services/agent-settings'
import { writeAuditLog } from '@/services/audit-log'
import { LESSON_RETENTION_DAYS, lessonNote, type LessonOutcome } from './office-learning-rules'

const store = new SupabaseMemoryStore()

export async function saveReviewerLesson(input: { orgId: string; userId: string; runId: string; decision: string; lesson: string | null }): Promise<LessonOutcome> {
  if (!input.lesson) return 'none'
  try {
    if (!(await loadAgentSettings(input.orgId)).memoryEnabled) return 'memory_off'
    // The note is written as an agent suggestion, so it is always pending until an owner or admin approves it.
    // The writer role is only what the store needs to accept an organization note; it grants nothing else.
    const result = await createMemory({ store }, { orgId: input.orgId, userId: input.userId, role: 'admin', accessibleProjectIds: [] }, {
      scope: { kind: 'org' }, kind: 'procedure', source: 'agent', sourceRunId: input.runId, content: lessonNote(input.lesson), retentionDays: LESSON_RETENTION_DAYS,
    })
    if (!result.ok) return 'not_saved'
    await writeAuditLog({ orgId: input.orgId, userId: input.userId, action: 'memory.lesson_proposed', resourceType: 'agent_memory', resourceId: result.record.id, metadata: { runId: input.runId, decision: input.decision } })
      .catch(error => logger.error({ orgId: input.orgId, error }, 'Lesson audit log failed'))
    return 'saved'
  } catch (error) {
    logger.error({ orgId: input.orgId, error }, 'Reviewer lesson could not be saved')
    return 'not_saved'
  }
}
