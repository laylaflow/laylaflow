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

// How an instant answer is sent back on each channel (connection type, operation, input).
const CHANNEL_SEND: Record<string, { integration: string; operation: string; input: (customerId: string, text: string) => Record<string, unknown> }> = {
  whatsapp: { integration: 'whatsapp', operation: 'send_text', input: (to, text) => ({ to, text }) },
  messenger: { integration: 'facebook_messenger', operation: 'send_message', input: (id, text) => ({ recipient_id: id, text }) },
  telegram: { integration: 'telegram', operation: 'send_message', input: (id, text) => ({ chat_id: id, text }) },
}

export const jarvisTriggerExecutor: NodeExecutor = {
  type: 'jarvis_trigger',
  async execute({ context }) {
    const envelope = context.triggerData && typeof context.triggerData === 'object'
      ? (context.triggerData as Record<string, unknown>).jarvisCommand
      : null
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      return { output: {}, error: { message: 'Jarvis Trigger requires a verified inbound command envelope.', code: 'JARVIS_COMMAND_REQUIRED', retryable: false }, durationMs: 0 }
    }
    const command = envelope as Record<string, unknown>
    if (command.jarvisTriggered !== true || typeof command.command !== 'string' || typeof command.intent !== 'string' || typeof command.channel !== 'string' || typeof command.senderId !== 'string') {
      return { output: {}, error: { message: 'The Jarvis command envelope is incomplete or untrusted.', code: 'JARVIS_COMMAND_INVALID', retryable: false }, durationMs: 0 }
    }
    return { output: {
      trigger: command.trigger && typeof command.trigger === 'object' && !Array.isArray(command.trigger) ? command.trigger : {},
      command: command.command.slice(0, 10000), intent: command.intent.slice(0, 1000),
      entities: command.entities && typeof command.entities === 'object' && !Array.isArray(command.entities) ? command.entities : {},
      channel: command.channel, senderId: command.senderId.slice(0, 256), jarvisTriggered: true,
    }, durationMs: 0 }
  },
}

export const conversationTriggerExecutor: NodeExecutor = {
  type: 'conversation_trigger',
  async execute({ node, context, orgId, projectId, signal }) {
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
    let replySent = false
    let replyError: string | null = null
    const credentialId = typeof node.data.credentialId === 'string' && node.data.credentialId ? node.data.credentialId : undefined
    const result = await processInboundMessage({
      orgId,
      customerId: turn.customerId,
      channel: turn.channel,
      message: turn.message,
      credentialId,
      fastPathConfig: {
        fastPathEnabled: node.data.fastPathEnabled !== false,
        typingIndicator: false,
      },
      // With a connection chosen, an instant answer is sent straight back on the customer's channel.
      // Without one it is only recorded and returned, so a later message step can send it.
      sendReply: async (text: string) => {
        fastPathReply = text
        if (!credentialId) return true
        const send = CHANNEL_SEND[turn.channel]
        if (!send) { replyError = `Automatic replies are not available on ${turn.channel} yet; send fastPathReply with a message step.`; return false }
        if (!projectId) { replyError = 'The run has no project, so the reply could not be sent.'; return false }
        const { executeIntegrationOperation } = await import('../integration-manager')
        const sent = await executeIntegrationOperation(credentialId, send.operation, send.input(turn.customerId, text), signal, { projectId, integrationId: send.integration, requireValid: true, orgId })
        if (sent.error) { replyError = sent.error; return false }
        replySent = true
        return true
      },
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
        replySent,
        replyError,
        fastPathIntent: result.fastPath.intent,
      },
      durationMs: Date.now() - started,
    }
  },
}
