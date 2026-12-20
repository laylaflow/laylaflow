// WhatsApp Trigger fan-out. The office WhatsApp route verifies each Meta delivery with the office's own app
// secret and de-duplicates it by Meta's message id. After that, every active canvas workflow in the same
// organization that has a whatsapp_trigger node bound to the delivering phone number is started with the
// message. The office's own intake run is unchanged; this is an additional, best-effort fan-out.
//
// Binding: a node only receives messages for its own phoneNumberId. Without that binding, every message in
// an organization would start every whatsapp_trigger workflow.
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import type { WorkflowDefinition } from '@/lib/types'
import { startExecution } from './execution-engine'
import type { NormalizedSocialEvent } from './social-event-normalizer'

const MAX_ORG_WORKFLOWS = 500

export function idempotencyKeyForWhatsappMessage(messageId: string, workflowId: string): string {
  return `whatsapp:${messageId}:${workflowId}`
}

/** True when the definition has an enabled whatsapp_trigger bound to this phone number. */
export function definitionHasWhatsappTriggerFor(definition: unknown, phoneNumberId: string): boolean {
  const nodes = (definition as { nodes?: unknown } | null)?.nodes
  if (!Array.isArray(nodes) || !phoneNumberId) return false
  return nodes.some(node => {
    if (!node || typeof node !== 'object') return false
    const typed = node as { type?: unknown; data?: unknown }
    if (typed.type !== 'whatsapp_trigger') return false
    const data = (typed.data && typeof typed.data === 'object' ? typed.data : {}) as Record<string, unknown>
    return data.enabled !== false && String(data.phoneNumberId ?? '').trim() === phoneNumberId
  })
}

/** The fields the whatsapp_trigger node shapes. raw is the normalized event, never the Meta request body. */
export function whatsappTriggerData(event: NormalizedSocialEvent): Record<string, unknown> {
  // Undefined values are dropped: the trigger-data validator rejects them.
  return Object.fromEntries(Object.entries({
    senderPhone: event.senderId,
    senderName: event.senderName || event.senderId,
    messageType: event.messageType,
    text: event.text,
    mediaId: event.mediaId || undefined,
    raw: event,
  }).filter(([, value]) => value !== undefined))
}

export async function dispatchWhatsappTriggers(input: {
  orgId: string
  phoneNumberId: string
  event: NormalizedSocialEvent
}): Promise<number> {
  // Without Meta's message id there is no safe idempotency key, so nothing is started.
  if (!input.event.id || !input.phoneNumberId) return 0
  const { data: projects, error: projectsError } = await supabaseAdmin
    .from(TABLES.projects)
    .select('id')
    .eq('org_id', input.orgId)
    .limit(MAX_ORG_WORKFLOWS)
  if (projectsError) throw projectsError
  const projectIds = (projects ?? []).map(p => String((p as { id: unknown }).id))
  if (projectIds.length === 0) return 0

  const { data: workflows, error: workflowsError } = await supabaseAdmin
    .from(TABLES.workflows)
    .select('id, project_id, is_active, definition, published_definition, published_version, version')
    .in('project_id', projectIds)
    .eq('is_active', true)
    .limit(MAX_ORG_WORKFLOWS)
  if (workflowsError) throw workflowsError

  let started = 0
  for (const wf of (workflows ?? []) as Array<Record<string, unknown>>) {
    const definition = (wf.published_definition ?? wf.definition) as WorkflowDefinition | null
    if (!definition || !definitionHasWhatsappTriggerFor(definition, input.phoneNumberId)) continue
    const targetId = String(wf.id)
    try {
      await startExecution({
        workflowId: targetId,
        projectId: String(wf.project_id),
        triggeredBy: 'whatsapp',
        triggerData: whatsappTriggerData(input.event),
        workflowDefinition: definition,
        workflowVersion: Number(wf.published_version ?? (wf.version || 1)),
        background: true,
        requireActive: true,
        triggerIdempotencyKey: idempotencyKeyForWhatsappMessage(input.event.id ?? '', targetId),
      })
      started += 1
    } catch (error) {
      // One workflow's failure must not stop the others, and must not change the answer to Meta.
      logger.error({ orgId: input.orgId, targetWorkflowId: targetId, error }, 'WhatsApp trigger dispatch failed for one workflow')
    }
  }
  return started
}
