import { createHandlers, ok, notFound, verifyOrgAccess } from '@/lib/api-handler'
import { TABLES } from '@/lib/db'
import { redactSensitive } from '@/lib/redaction'
import { decodeSensitiveField } from '@/services/data-encryption'

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.executions, id, ctx.orgId)
    if (!resource) return notFound('Execution not found')
    const safe = {
      id: resource.id, workflow_id: resource.workflow_id, project_id: resource.project_id, workflow_version: resource.workflow_version,
      timeout_ms: resource.timeout_ms,
      replay_of: resource.replay_of ?? null,
      status: resource.status, triggered_by: resource.triggered_by,
      wait_kind: resource.wait_kind ?? null,
      trigger_data: redactSensitive(decodeSensitiveField('executions', 'trigger_data', resource.trigger_data)),
      context: redactSensitive(decodeSensitiveField('executions', 'context', resource.context)), current_node_id: resource.current_node_id,
      error: redactSensitive(decodeSensitiveField('executions', 'error', resource.error)),
      created_by: resource.created_by, created_at: resource.created_at, started_at: resource.started_at,
      finished_at: resource.finished_at, duration_ms: resource.duration_ms, updated_at: resource.updated_at,
    }
    return ok(safe)
  },
})

export const { GET } = handlers
