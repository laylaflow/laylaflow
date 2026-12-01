/**
 * Conversation Session Service — manages real-time chat sessions for the
 * conversation trigger. When a customer sends a message via WhatsApp,
 * Messenger, or Telegram, this service:
 *
 *   1. Finds or creates a conversation session (per org + channel + customer)
 *   2. Appends the customer's message to the session's history
 *   3. Calls checkFastPath to see if the message can be answered instantly
 *   4. If fast-path matches: sends the instant reply via the channel connector
 *      and logs it as a fast-path message (no pipeline run needed)
 *   5. If fast-path doesn't match: sends a typing indicator via the channel
 *      connector, then lets the caller start the full pipeline
 *
 * This is the bridge between the webhook route and the fast-path module.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkFastPath, DEFAULT_TYPING_MESSAGE, type FastPathResult } from '@/lib/conversation-fast-path'
import logger from '@/lib/logger'

export interface ConversationSession {
  id: string
  orgId: string
  workflowId: string | null
  customerId: string
  channel: string
  credentialId: string | null
  messages: Array<{ role: string; content: string; timestamp: string; fastPath?: boolean }>
  activeRunId: string | null
  status: string
  messageCount: number
}

export interface InboundMessageResult {
  session: ConversationSession | null
  fastPath: FastPathResult
  /** True when the fast-path sent an instant reply and the pipeline should NOT run. */
  repliedInstantly: boolean
  /** True when a typing indicator was sent and the pipeline SHOULD run. */
  typingSent: boolean
}

/**
 * Process an inbound customer message: find/create the session, append the
 * message, check the fast-path, and optionally send a typing indicator.
 *
 * The caller is responsible for starting the pipeline when
 * `repliedInstantly === false` (i.e. the fast-path didn't match).
 */
export async function processInboundMessage(params: {
  orgId: string
  customerId: string
  channel: string
  message: string
  credentialId?: string
  workflowId?: string
  /** The fast-path config from the conversation trigger node. */
  fastPathConfig: { fastPathEnabled: boolean; typingIndicator: boolean; typingMessage?: string }
  /** Optional: a function that sends the typing indicator via the channel connector.
   *  When omitted, the typing indicator is skipped (the pipeline just runs without it). */
  sendTyping?: () => Promise<boolean>
  /** Optional: a function that sends an instant reply via the channel connector.
   *  When omitted, the fast-path reply is only logged, not sent. */
  sendReply?: (text: string) => Promise<boolean>
}): Promise<InboundMessageResult> {
  const { orgId, customerId, channel, message, credentialId, workflowId, fastPathConfig, sendTyping, sendReply } = params

  // 1. Find or create the conversation session.
  const session = await findOrCreateSession(orgId, customerId, channel, credentialId, workflowId)
  if (!session) {
    logger.warn({ orgId, customerId, channel }, 'Could not find or create conversation session')
    return { session: null, fastPath: { matched: false, reply: null, intent: null, continueToPipeline: false }, repliedInstantly: false, typingSent: false }
  }

  // 2. Append the customer's message to the session history.
  await appendMessage(session.id, { role: 'customer', content: message })

  // 3. Check the fast-path.
  const fastPath = checkFastPath(message, fastPathConfig)

  if (fastPath.matched) {
    // 4a. Fast-path matched — send the instant reply (if any).
    if (fastPath.reply && sendReply) {
      const sent = await sendReply(fastPath.reply)
      if (sent) {
        await appendMessage(session.id, { role: 'agent', content: fastPath.reply, fastPath: true })
        logger.info({ orgId, customerId, channel, intent: fastPath.intent }, 'Fast-path reply sent')
        return { session, fastPath, repliedInstantly: true, typingSent: false }
      }
    }
    // Spam detected (reply is null) or sendReply failed — don't start the pipeline.
    if (!fastPath.continueToPipeline) {
      return { session, fastPath, repliedInstantly: true, typingSent: false }
    }
  }

  // 4b. Fast-path didn't match — send the typing indicator (if configured).
  let typingSent = false
  if (fastPathConfig.typingIndicator && sendTyping) {
    typingSent = await sendTyping()
    if (!typingSent) {
      logger.warn({ orgId, customerId, channel }, 'Typing indicator was not delivered')
    }
  }

  return { session, fastPath, repliedInstantly: false, typingSent }
}

/**
 * Append a reply from the pipeline to the conversation session. Called by
 * the pipeline executor when it sends a reply to the customer.
 */
export async function appendAgentReply(sessionId: string, reply: string, runId?: string): Promise<void> {
  await appendMessage(sessionId, { role: 'agent', content: reply, ...(runId ? { runId } : {}) })
}

async function findOrCreateSession(orgId: string, customerId: string, channel: string, credentialId?: string, workflowId?: string): Promise<ConversationSession | null> {
  // Try to find an existing active session.
  const { data: existing, error: findError } = await supabaseAdmin
    .from(TABLES.office_blueprint_conversations)
    .select('*')
    .eq('org_id', orgId)
    .eq('channel', channel)
    .eq('customer_id', customerId)
    .eq('status', 'active')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (findError) {
    logger.error({ error: findError, orgId, customerId, channel }, 'Failed to find conversation session')
    return null
  }

  if (existing) {
    // Refresh the session's last_message_at and expiry.
    await supabaseAdmin
      .from(TABLES.office_blueprint_conversations)
      .update({
        last_message_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
      })
      .eq('id', existing.id)

    const row = existing as Record<string, unknown>
    return {
      id: String(row.id),
      orgId: String(row.org_id),
      workflowId: (row.workflow_id as string) ?? null,
      customerId: String(row.customer_id),
      channel: String(row.channel),
      credentialId: (row.credential_id as string) ?? null,
      messages: (row.messages as Array<{ role: string; content: string; timestamp: string }>) ?? [],
      activeRunId: (row.active_run_id as string) ?? null,
      status: String(row.status),
      messageCount: Number(row.message_count ?? 0),
    }
  }

  // Create a new session.
  const { data: created, error: createError } = await supabaseAdmin
    .from(TABLES.office_blueprint_conversations)
    .insert({
      org_id: orgId,
      customer_id: customerId,
      channel,
      credential_id: credentialId ?? null,
      workflow_id: workflowId ?? null,
      status: 'active',
    })
    .select('*')
    .single()

  if (createError) {
    logger.error({ error: createError, orgId, customerId, channel }, 'Failed to create conversation session')
    return null
  }

  const row = created as Record<string, unknown>
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    workflowId: (row.workflow_id as string) ?? null,
    customerId: String(row.customer_id),
    channel: String(row.channel),
    credentialId: (row.credential_id as string) ?? null,
    messages: [],
    activeRunId: null,
    status: 'active',
    messageCount: 0,
  }
}

async function appendMessage(sessionId: string, message: { role: string; content: string; timestamp?: string; fastPath?: boolean; runId?: string }): Promise<void> {
  const entry = {
    role: message.role,
    content: message.content,
    timestamp: message.timestamp || new Date().toISOString(),
    ...(message.fastPath ? { fastPath: true } : {}),
    ...(message.runId ? { runId: message.runId } : {}),
  }

  // Append to the messages JSONB array + increment message_count.
  const { data: current, error: readError } = await supabaseAdmin
    .from(TABLES.office_blueprint_conversations)
    .select('messages, message_count')
    .eq('id', sessionId)
    .maybeSingle()

  if (readError || !current) {
    logger.warn({ error: readError, sessionId }, 'Could not read session for message append')
    return
  }

  const messages = (current as { messages?: unknown[] }).messages ?? []
  messages.push(entry)

  await supabaseAdmin
    .from(TABLES.office_blueprint_conversations)
    .update({
      messages,
      message_count: ((current as { message_count?: number }).message_count ?? 0) + 1,
      last_message_at: new Date().toISOString(),
    })
    .eq('id', sessionId)
}

/**
 * Get the conversation history for a session, used as the trigger payload
 * context for the pipeline. Returns the last N messages.
 */
export async function getConversationHistory(sessionId: string, limit = 20): Promise<Array<{ role: string; content: string; timestamp: string }>> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.office_blueprint_conversations)
    .select('messages')
    .eq('id', sessionId)
    .maybeSingle()

  if (error || !data) return []
  const messages = (data as { messages?: Array<{ role: string; content: string; timestamp: string }> }).messages ?? []
  return messages.slice(-limit)
}

/**
 * Mark a session as having an active pipeline run.
 */
export async function setActiveRun(sessionId: string, runId: string): Promise<void> {
  await supabaseAdmin
    .from(TABLES.office_blueprint_conversations)
    .update({ active_run_id: runId })
    .eq('id', sessionId)
}

/**
 * Mark a session's pipeline run as complete.
 */
export async function clearActiveRun(sessionId: string): Promise<void> {
  await supabaseAdmin
    .from(TABLES.office_blueprint_conversations)
    .update({ active_run_id: null })
    .eq('id', sessionId)
}
