import type { NodeExecutor } from './types'

export const webhookTriggerExecutor: NodeExecutor = {
  type: 'webhook_trigger',
  async execute({ context }) {
    return { output: { trigger: context.triggerData || {} }, durationMs: 0 }
  },
}

export const manualTriggerExecutor: NodeExecutor = {
  type: 'manual_trigger',
  async execute({ context }) {
    return { output: { trigger: context.triggerData || {}, startedManually: true }, durationMs: 0 }
  },
}

// Scheduled runs are claimed by the execution worker (claim_due_schedules RPC),
// which starts executions with triggeredBy='schedule' and triggerData
// { scheduleId, scheduledAt }. This executor simply surfaces that data
// downstream, mirroring webhook/manual trigger behavior.
export const scheduleTriggerExecutor: NodeExecutor = {
  type: 'schedule_trigger',
  async execute({ context }) {
    const triggerData = (context.triggerData && typeof context.triggerData === 'object')
      ? context.triggerData as Record<string, unknown>
      : {}
    return {
      output: {
        trigger: triggerData,
        scheduled: true,
        ...(typeof triggerData.scheduleId === 'string' ? { scheduleId: triggerData.scheduleId } : {}),
        ...(typeof triggerData.scheduledAt === 'string' ? { scheduledAt: triggerData.scheduledAt } : {}),
      },
      durationMs: 0,
    }
  },
}

// Event trigger runs (polling) are delivered by the worker's event-trigger
// sweep (claim_due_event_triggers RPC), which starts executions with
// triggeredBy='event' and triggerData { eventTriggerId, integration, event,
// eventId, data }. This executor surfaces that data downstream, mirroring the
// schedule trigger.
export const eventTriggerExecutor: NodeExecutor = {
  type: 'event_trigger',
  async execute({ context }) {
    const triggerData = (context.triggerData && typeof context.triggerData === 'object')
      ? context.triggerData as Record<string, unknown>
      : {}
    return {
      output: {
        trigger: triggerData,
        eventTriggered: true,
        ...(typeof triggerData.eventTriggerId === 'string' ? { eventTriggerId: triggerData.eventTriggerId } : {}),
        ...(typeof triggerData.integration === 'string' ? { integration: triggerData.integration } : {}),
        ...(typeof triggerData.event === 'string' ? { event: triggerData.event } : {}),
        ...(typeof triggerData.eventId === 'string' ? { eventId: triggerData.eventId } : {}),
        ...((triggerData.data && typeof triggerData.data === 'object') ? { payload: triggerData.data } : {}),
      },
      durationMs: 0,
    }
  },
}

// Conversation trigger. A customer message reaches the workflow through the signed webhook ingress
// (Meta delivers WhatsApp / Messenger / Instagram messages as `socialEvents`; any other channel can post
// { message, customerId, channel } directly). This step finds the chat session, records the message,
// runs the instant-answer (fast-path) check and hands the workflow the message plus the chat history.
// A fast-path answer is returned as `fastPathReply` with `repliedInstantly: true`; put a Condition on
// `repliedInstantly` to skip the slow pipeline and send `fastPathReply` with the channel's message step.
type ConversationTurn = { message: string; customerId: string; channel: string }

export function readConversationTurn(triggerData: Record<string, unknown>, channelSetting: string): ConversationTurn | null {
  const events = Array.isArray(triggerData.socialEvents) ? triggerData.socialEvents as Array<Record<string, unknown>> : []
  const inbound = events.find(event => event && event.kind === 'message' && event.direction === 'inbound' && typeof event.senderId === 'string' && event.senderId && typeof event.text === 'string' && event.text.trim())
  if (inbound) {
    const platform = String(inbound.platform || '')
    const channel = platform === 'facebook' ? 'messenger' : platform || channelSetting
    return { message: String(inbound.text).trim(), customerId: String(inbound.senderId), channel }
  }
  // Telegram bot updates: { message: { text, chat: { id } } }
  const telegram = triggerData.message && typeof triggerData.message === 'object' ? triggerData.message as Record<string, unknown> : null
  if (telegram && typeof telegram.text === 'string' && telegram.text.trim()) {
    const chat = telegram.chat && typeof telegram.chat === 'object' ? telegram.chat as Record<string, unknown> : {}
    const chatId = typeof chat.id === 'number' || typeof chat.id === 'string' ? String(chat.id) : ''
    if (chatId) return { message: telegram.text.trim().slice(0, 10_000), customerId: chatId, channel: 'telegram' }
  }
  const message = typeof triggerData.message === 'string' ? triggerData.message.trim() : ''
  const customerId = typeof triggerData.customerId === 'string' ? triggerData.customerId.trim() : ''
  if (message && customerId) {
    const channel = typeof triggerData.channel === 'string' && triggerData.channel.trim() ? triggerData.channel.trim() : channelSetting
    return { message: message.slice(0, 10_000), customerId, channel }
  }
  return null
}

export const conversationTriggerExecutor: NodeExecutor = {
  type: 'conversation_trigger',
  async execute({ node, context, orgId }) {
    const started = Date.now()
    const triggerData = (context.triggerData && typeof context.triggerData === 'object' ? context.triggerData : {}) as Record<string, unknown>
    const turn = readConversationTurn(triggerData, String(node.data.channel || 'whatsapp'))
    if (!turn) {
      return { output: {}, error: { message: 'No customer message was found. The Conversation Trigger needs a delivery that carries a text message and who sent it.', code: 'NO_CUSTOMER_MESSAGE', retryable: false }, durationMs: Date.now() - started }
    }
    if (!orgId) {
      return { output: {}, error: { message: 'The Conversation Trigger could not tell which workspace this run belongs to.', code: 'NO_ORG', retryable: false }, durationMs: Date.now() - started }
    }
    const { processInboundMessage, getConversationHistory } = await import('../conversation-session')
    const { buildConversationTriggerPayload } = await import('@/lib/conversation-fast-path')
    let fastPathReply: string | null = null
    const result = await processInboundMessage({
      orgId,
      customerId: turn.customerId,
      channel: turn.channel,
      message: turn.message,
      credentialId: typeof node.data.credentialId === 'string' && node.data.credentialId ? node.data.credentialId : undefined,
      fastPathConfig: {
        fastPathEnabled: node.data.fastPathEnabled !== false,
        typingIndicator: false,
      },
      // The reply is recorded in the chat history and returned to the workflow; a later message step sends it.
      sendReply: async (text: string) => { fastPathReply = text; return true },
    })
    if (!result.session) {
      return { output: {}, error: { message: 'The chat session could not be saved, so the run was stopped before replying.', code: 'SESSION_UNAVAILABLE', retryable: true }, durationMs: Date.now() - started }
    }
    const history = await getConversationHistory(result.session.id)
    const payload = buildConversationTriggerPayload(turn.message, turn.customerId, turn.channel, result.session.id, history)
    return {
      output: {
        ...payload,
        trigger: triggerData,
        repliedInstantly: result.repliedInstantly,
        fastPathReply,
        fastPathIntent: result.fastPath.intent,
      },
      durationMs: Date.now() - started,
    }
  },
}
