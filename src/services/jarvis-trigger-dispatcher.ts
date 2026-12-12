import { createHash } from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import type { WorkflowDefinition } from '@/lib/types'
import {
  routeJarvisCommandToWorkflows,
  type JarvisInboundEvent,
  type JarvisWorkflowCandidate,
} from '@/lib/jarvis-trigger-router'
import { checkPlanLimitForProject } from '@/lib/plan-limits'
import { startExecution } from '@/services/execution-engine'

type WorkflowRow = {
  id: string
  project_id: string
  is_active: boolean
  is_valid: boolean
  definition: WorkflowDefinition
  published_definition: WorkflowDefinition | null
  published_version: number | null
  version: number
}

/**
 * Dispatch a command received by a trusted channel adapter.
 * orgId and senderId must come from verified session/signature data, never
 * arbitrary request JSON. Workflow lookup is scoped to that organization.
 */
export async function dispatchJarvisCommand(event: JarvisInboundEvent): Promise<Array<{ workflowId: string; executionId: string }>> {
  if (!event.orgId || !event.senderId || !event.command?.trim()) {
    throw new Error('A verified organization, sender and non-empty command are required')
  }
  const { data: projects, error: projectError } = await supabaseAdmin
    .from(TABLES.projects).select('id').eq('org_id', event.orgId)
  if (projectError) throw new Error('Jarvis could not resolve organization projects')
  const projectIds = (projects ?? []).map((row: { id: string }) => row.id)
  if (!projectIds.length) return []

  const { data: workflows, error: workflowError } = await supabaseAdmin
    .from(TABLES.workflows)
    .select('id, project_id, is_active, is_valid, definition, published_definition, published_version, version')
    .in('project_id', projectIds)
    .eq('is_active', true)
    .eq('is_valid', true)
  if (workflowError) throw new Error('Jarvis could not load active workflows')

  const rows = (workflows ?? []) as WorkflowRow[]
  const candidates: JarvisWorkflowCandidate[] = rows.flatMap(row => {
    const definition = row.published_definition ?? row.definition
    const node = definition?.nodes?.find(item => item.type === 'jarvis_trigger')
    if (!node) return []
    return [{
      workflowId: row.id,
      orgId: event.orgId,
      active: row.is_active && row.is_valid,
      config: {
        intentDescription: typeof node.data.intentDescription === 'string' ? node.data.intentDescription : '',
        triggerKeywords: Array.isArray(node.data.triggerKeywords) ? node.data.triggerKeywords.filter((v): v is string => typeof v === 'string') : [],
        channels: Array.isArray(node.data.channels) ? node.data.channels.filter((v): v is string => typeof v === 'string') : [],
        requireApprovalForExternal: node.data.requireApprovalForExternal !== false,
      },
    }]
  })
  const matches = routeJarvisCommandToWorkflows(event, candidates)
  const result: Array<{ workflowId: string; executionId: string }> = []
  const eventId = ['eventId', 'messageId', 'update_id', 'MessageSid', 'id']
    .map(key => event.rawPayload?.[key])
    .find(value => typeof value === 'string' || typeof value === 'number')
  for (const match of matches) {
    const row = rows.find(item => item.id === match.workflowId)
    if (!row) continue
    const quota = await checkPlanLimitForProject(row.project_id)
    if (!quota.allowed) continue
    const definition = row.published_definition ?? row.definition
    const idempotencyKey = eventId === undefined ? undefined : createHash('sha256')
      .update(JSON.stringify([event.channel, event.senderId, String(eventId), row.id]))
      .digest('hex')
    const executionId = await startExecution({
      workflowId: row.id,
      projectId: row.project_id,
      triggeredBy: 'api',
      triggerData: { jarvisCommand: match.output },
      background: true,
      workflowDefinition: definition,
      workflowVersion: row.published_version ?? row.version,
      requireActive: true,
      definitionSource: 'published',
      ...(idempotencyKey ? { triggerIdempotencyKey: idempotencyKey } : {}),
    })
    result.push({ workflowId: row.id, executionId })
  }
  return result
}
