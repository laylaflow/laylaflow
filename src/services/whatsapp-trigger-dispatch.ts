// Durable WhatsApp trigger ingress. The event row is the acknowledgement
// boundary; the worker later discovers every matching workflow in bounded pages.
import type { WorkflowDefinition } from '@/lib/types'
import { persistWorkflowTriggerEvent } from './workflow-trigger-delivery'
import type { NormalizedSocialEvent } from './social-event-normalizer'

export function idempotencyKeyForWhatsappMessage(messageId: string, workflowId: string): string {
  return `whatsapp:${messageId}:${workflowId}`
}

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

/** Persisted trigger data is normalized and never contains the raw Meta request. */
export function whatsappTriggerData(event: NormalizedSocialEvent): Record<string, unknown> {
  return Object.fromEntries(Object.entries({
    senderPhone: event.senderId,
    senderName: event.senderName || event.senderId,
    messageType: event.messageType,
    text: event.text || undefined,
    timestamp: event.timestamp || undefined,
    messageId: event.id || undefined,
    conversationId: event.conversationId || undefined,
    mediaId: event.mediaId || undefined,
    attachments: event.attachments?.length ? event.attachments : undefined,
  }).filter(([, value]) => value !== undefined))
}

export async function dispatchWhatsappTriggers(input: {
  orgId: string
  phoneNumberId: string
  event: NormalizedSocialEvent
}): Promise<number> {
  if (!input.phoneNumberId || !input.event.id) return 0
  await persistWorkflowTriggerEvent({
    eventType: 'whatsapp',
    sourceEventId: input.event.id,
    orgId: input.orgId,
    payload: { phoneNumberId: input.phoneNumberId, triggerData: whatsappTriggerData(input.event) },
  })
  return 1
}

export type { WorkflowDefinition }

