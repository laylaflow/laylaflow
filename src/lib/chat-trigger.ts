/**
 * Public chat for the Webhook Trigger step: a page where visitors talk to a workflow. Each message
 * starts a run, and the reply is the text one chosen step produces. Pure functions, safe in the
 * browser and on the server.
 *
 * Set up on the Webhook Trigger step (`data.chat`):
 *   enabled, title, welcome, placeholder, replyFrom (the id of the step whose text is the reply)
 * and served at /c/{path} for the step's webhook path.
 *
 * The workflow reads {{ trigger.message }} (this message), {{ trigger.history }} (the earlier turns
 * as plain text) and {{ trigger.sessionId }}. Visitors only ever receive the reply text of the
 * chosen step; nothing else about a run is exposed.
 */

export interface ChatConfig {
  enabled: boolean
  title: string
  welcome: string
  placeholder: string
  replyFrom: string
}

export const CHAT_LIMITS = {
  titleMax: 120,
  welcomeMax: 500,
  placeholderMax: 120,
  messageMax: 2000,
  historyTurns: 10,
  historyChars: 6000,
  replyMax: 4000,
  /** The largest request the public chat route reads. */
  bodyMaxBytes: 32 * 1024,
} as const

export const DEFAULT_CHAT_WELCOME = 'Hi! How can I help?'
export const DEFAULT_CHAT_PLACEHOLDER = 'Type your message'

const SESSION_PATTERN = /^[A-Za-z0-9_-]{8,64}$/

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function readChatConfig(nodeData: Record<string, unknown> | undefined): ChatConfig | null {
  const raw = nodeData?.chat
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const chat = raw as Record<string, unknown>
  return {
    enabled: chat.enabled === true,
    title: str(chat.title).trim(),
    welcome: str(chat.welcome).trim() || DEFAULT_CHAT_WELCOME,
    placeholder: str(chat.placeholder).trim() || DEFAULT_CHAT_PLACEHOLDER,
    replyFrom: str(chat.replyFrom).trim(),
  }
}

/** Problems with a chat's settings, in plain words. Empty means fine. `stepIds` are the ids that exist in the workflow. */
export function validateChatConfig(config: ChatConfig, stepIds?: string[]): string[] {
  const problems: string[] = []
  if (config.title.length > CHAT_LIMITS.titleMax) problems.push(`The chat title must be ${CHAT_LIMITS.titleMax} characters or fewer`)
  if (config.welcome.length > CHAT_LIMITS.welcomeMax) problems.push(`The welcome message must be ${CHAT_LIMITS.welcomeMax} characters or fewer`)
  if (config.placeholder.length > CHAT_LIMITS.placeholderMax) problems.push(`The input hint must be ${CHAT_LIMITS.placeholderMax} characters or fewer`)
  if (!config.replyFrom) problems.push('Choose which step writes the reply')
  else if (stepIds && !stepIds.includes(config.replyFrom)) problems.push('The step chosen to write the reply no longer exists')
  return problems
}

export type ChatMessageResult =
  | { ok: true; message: string; sessionId: string; history: string }
  | { ok: false; message: string }

/** Clean what a visitor sent: the message, a session id (made up by the page) and the last few turns. */
export function validateChatMessage(input: unknown): ChatMessageResult {
  const body = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
  const message = typeof body.message === 'string' ? body.message.trim() : ''
  if (!message) return { ok: false, message: 'Type a message first' }
  if (message.length > CHAT_LIMITS.messageMax) return { ok: false, message: `Messages can be up to ${CHAT_LIMITS.messageMax} characters` }
  const sessionId = typeof body.sessionId === 'string' && SESSION_PATTERN.test(body.sessionId) ? body.sessionId : ''
  if (!sessionId) return { ok: false, message: 'This chat session is not valid. Refresh the page and try again.' }

  const turns = Array.isArray(body.history) ? body.history.slice(-CHAT_LIMITS.historyTurns) : []
  const lines: string[] = []
  for (const turn of turns) {
    if (!turn || typeof turn !== 'object') continue
    const t = turn as Record<string, unknown>
    const text = typeof t.text === 'string' ? t.text.trim().slice(0, CHAT_LIMITS.messageMax) : ''
    if (!text) continue
    lines.push(`${t.role === 'assistant' ? 'Assistant' : 'Visitor'}: ${text}`)
  }
  let history = lines.join('\n')
  if (history.length > CHAT_LIMITS.historyChars) history = history.slice(history.length - CHAT_LIMITS.historyChars)
  return { ok: true, message, sessionId, history }
}

/** The reply text out of a step's output: the usual text fields, or the output itself when it is a string. */
export function extractReplyText(output: unknown): string {
  let text = ''
  if (typeof output === 'string') text = output
  else if (output && typeof output === 'object' && !Array.isArray(output)) {
    const o = output as Record<string, unknown>
    for (const key of ['response', 'text', 'reply', 'message', 'content', 'output']) {
      if (typeof o[key] === 'string' && (o[key] as string).trim()) { text = o[key] as string; break }
    }
  }
  return text.trim().slice(0, CHAT_LIMITS.replyMax)
}
