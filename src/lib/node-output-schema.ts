/**
 * Declared output keys for node types whose executors were read and verified.
 *
 * Only a CLOSED entry is checked: a template that asks for a key not listed here is
 * a save-time error. A node type with no entry (dynamic, unverified, or helper-built
 * outputs) is never checked, so valid references to it can never be blocked.
 *
 * Types are documentation for review and future checks; the validator checks key names.
 */
export type PortType = 'text' | 'number' | 'boolean' | 'list' | 'object' | 'any' | 'trigger'

type Keys = Record<string, PortType>

const TRIGGER: Keys = { trigger: 'trigger' }

export const CLOSED_OUTPUT_SCHEMAS: Readonly<Record<string, Keys>> = {
  webhook_trigger: { ...TRIGGER },
  manual_trigger: { ...TRIGGER, startedManually: 'boolean' },
  schedule_trigger: { ...TRIGGER, scheduled: 'boolean', scheduleId: 'text', scheduledAt: 'text' },
  event_trigger: { ...TRIGGER, eventTriggered: 'boolean', eventTriggerId: 'text', integration: 'text', event: 'text', eventId: 'text', payload: 'object' },
  conversation_trigger: {
    ...TRIGGER, message: 'text', customerId: 'text', channel: 'text', conversationId: 'text', history: 'list', receivedAt: 'text',
    repliedInstantly: 'boolean', fastPathReply: 'text', replySent: 'boolean', replyError: 'text', fastPathIntent: 'text',
  },
  condition: { branch: 'text', result: 'boolean' },
  router: { branch: 'text', route: 'text' },
  set_variable: { value: 'any', context: 'object' },
  code: { result: 'any', logs: 'list' },
  javascript: { result: 'any', logs: 'list' },
  python: { result: 'any', logs: 'list' },
  delay: { delayedAt: 'text' },
  iterator: { items: 'list', count: 'number', first: 'any' },
  aggregator: { items: 'list', count: 'number', groups: 'object' },
  formula: { result: 'any' },
  http_request: { status: 'number', data: 'any', headers: 'object', pages: 'any', itemCount: 'number', truncated: 'boolean' },
  slack_message: { messageId: 'text', messageTs: 'text', channelId: 'text', sent: 'boolean', text: 'text', blocks: 'list' },
  whatsapp_message: { messageSid: 'text', status: 'text', dateCreated: 'text', sent: 'boolean', to: 'text', from: 'text', body: 'text' },
  gmail_send: { messageId: 'text', threadId: 'text', labelIds: 'list', sent: 'boolean', to: 'text' },
  data_store: {
    deleted: 'boolean', key: 'text', store: 'text', found: 'boolean', value: 'any', first: 'object', records: 'list', count: 'number',
    row: 'object', created: 'boolean', updatedAt: 'text', previous: 'any', amount: 'number', maxRows: 'number',
  },
  respond_to_webhook: { responded: 'boolean', statusCode: 'number', alreadyResponded: 'boolean' },
  rag_query: {
    answer: 'text', sources: 'list', provider: 'text', allowServerPricingScopeFallback: 'boolean', trustedPricingRegion: 'text',
    trustedPricingTier: 'text', trustedPricingRateType: 'text', usage: 'object', durationMs: 'number',
  },
  openai_completion: {
    text: 'text', json: 'any', provider: 'text', usage: 'object', allowServerPricingScopeFallback: 'boolean', trustedPricingRegion: 'text',
    trustedPricingTier: 'text', trustedPricingRateType: 'text', jsonSchemaEnforced: 'boolean', selfHealAttempts: 'number',
    selfHealed: 'boolean', jsonSchemaErrors: 'list',
  },
  ai_agent: {
    response: 'text', model: 'text', provider: 'text', modelTier: 'text', modelSource: 'text', usage: 'object', toolCalls: 'list',
    toolsUsed: 'list', proposalsCreated: 'list', agentRunId: 'text', memoryIds: 'list',
  },
  format_social: {
    x_post: 'text', linkedin_post: 'text', instagram_caption: 'text', aspect_ratio_warning: 'boolean', enabledPlatforms: 'list',
    characterCounts: 'object', hashtagCounts: 'object', warnings: 'list', usage: 'object', provider: 'text', model: 'text', structuredOutput: 'boolean',
  },
  data_compare: { onlyA: 'list', same: 'list', onlyB: 'list', countA: 'number', countB: 'number', matchedCount: 'number', onlyACount: 'number', onlyBCount: 'number', sameCount: 'number' },
  file: {
    base64: 'text', mimeType: 'text', name: 'text', size: 'number', file: 'object', rows: 'list', headers: 'list', count: 'number',
    truncated: 'boolean', text: 'text', value: 'any',
  },
}

/**
 * The declared output keys for a step, or null when the step is not checked.
 *
 * A step with a pinned `deterministicOutput` (set on its data) returns that object's keys
 * plus `deterministic: true`, so its key set depends on its data and is not checked.
 * This mirrors the executors' pinned branch exactly.
 */
export function closedOutputKeysForNode(node: { type: string; data: Record<string, unknown> }): ReadonlySet<string> | null {
  const pinned = node.data.deterministicOutput
  if (pinned && typeof pinned === 'object' && !Array.isArray(pinned)) return null
  const schema = CLOSED_OUTPUT_SCHEMAS[node.type]
  return schema ? new Set(Object.keys(schema)) : null
}
