/**
 * Platform event catalog — the typed contract for native webhook
 * subscriptions.
 *
 * Every event delivered to a subscriber endpoint is a JSON envelope with a
 * stable shape:
 *
 *   {
 *     "id": "exec:<executionId>:completed",   // dedupe key, stable per event
 *     "type": "execution.completed",
 *     "api_version": "2026-11-01",            // bump on breaking payload changes
 *     "created_at": "2026-11-20T09:00:00.000Z",
 *     "org_id": "org-...",
 *     "data": { ...type-specific fields... }
 *   }
 *
 * Payload discipline (carried over from the audit): event payloads never
 * include trigger data, node inputs/outputs, credential material or raw
 * provider responses — only identifiers, statuses and bounded messages.
 */

export const EVENT_API_VERSION = '2026-11-01'

/** Events users can subscribe to. The v1 catalog: five core events. */
export const PLATFORM_EVENT_TYPES = [
  'execution.completed',
  'execution.failed',
  'workflow.published',
  'credential.rotated',
] as const

/**
 * Delivered directly to one subscription by the test-endpoint action.
 * It is intentionally NOT subscribable: a test delivery always reaches the
 * subscription it was sent from, regardless of its event_types filter.
 */
export const SUBSCRIPTION_TEST_EVENT_TYPE = 'subscription.test'

export const ALL_EVENT_TYPES = [...PLATFORM_EVENT_TYPES, SUBSCRIPTION_TEST_EVENT_TYPE] as const

export type PlatformEventType = (typeof PLATFORM_EVENT_TYPES)[number]
export type EventType = (typeof ALL_EVENT_TYPES)[number]

export interface EventDefinition {
  type: EventType
  description: string
  /** Keys the `data` object carries. Documentation, not enforcement. */
  dataFields: string[]
}

export const EVENT_CATALOG: Record<EventType, EventDefinition> = {
  'execution.completed': {
    type: 'execution.completed',
    description: 'A workflow execution finished successfully.',
    dataFields: ['executionId', 'workflowId', 'workflowName', 'projectId', 'status', 'durationMs', 'finishedAt'],
  },
  'execution.failed': {
    type: 'execution.failed',
    description: 'A workflow execution failed, timed out or was cancelled after starting.',
    dataFields: ['executionId', 'workflowId', 'workflowName', 'projectId', 'status', 'durationMs', 'finishedAt', 'errorMessage'],
  },
  'workflow.published': {
    type: 'workflow.published',
    description: 'A workflow was activated (published) in the organization.',
    dataFields: ['workflowId', 'workflowName', 'projectId', 'publishedBy'],
  },
  'credential.rotated': {
    type: 'credential.rotated',
    description: 'A stored credential token was rotated (for example an OAuth2 refresh).',
    dataFields: ['credentialId', 'integrationId', 'projectId', 'rotatedAt'],
  },
  'subscription.test': {
    type: 'subscription.test',
    description: 'A manually triggered test delivery for one subscription.',
    dataFields: ['subscriptionId', 'sentAt'],
  },
}

export function isEventType(value: unknown): value is EventType {
  return typeof value === 'string' && (ALL_EVENT_TYPES as readonly string[]).includes(value)
}

export function isSubscribableEventType(value: unknown): value is PlatformEventType {
  return typeof value === 'string' && (PLATFORM_EVENT_TYPES as readonly string[]).includes(value)
}

export interface EventEnvelope {
  id: string
  type: EventType
  api_version: string
  created_at: string
  org_id: string
  data: Record<string, unknown>
}

/** Build the delivery envelope. Pure — exported for tests. */
export function buildEventEnvelope(params: {
  eventId: string
  type: EventType
  orgId: string
  data: Record<string, unknown>
  createdAt?: Date
}): EventEnvelope {
  return {
    id: params.eventId,
    type: params.type,
    api_version: EVENT_API_VERSION,
    created_at: (params.createdAt ?? new Date()).toISOString(),
    org_id: params.orgId,
    data: params.data,
  }
}
