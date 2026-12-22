import { supabaseAdmin, TABLES } from '@/lib/db'
import { redactSecrets } from '@/lib/redaction'
import type { JarvisActionKind, JarvisProposal } from '@/services/jarvis-assistant'
import type { JarvisHistoryTurn } from '@/services/jarvis-assistant-turn'

/**
 * Saved LayPilot (internal name: jarvis) conversations.
 *
 * A conversation belongs to ONE person in ONE organization. Every read and write here takes both ids and
 * filters by them, so a member can never reach another member's chat, owners and admins included.
 *
 * What is stored: the message text (secret-looking values scrubbed first) and, for an assistant turn that
 * proposed an action, only a summary (kind and title). The signed confirmation token is never stored: it
 * expires after ten minutes and works only for the live session, so a reopened conversation shows the card
 * as expired and the person asks again. See supabase/migrations/0253_laypilot_conversations.sql.
 */

export const LAYPILOT_CONVERSATION_LIMITS = {
  /** Most conversations kept per person and organization; the oldest are dropped when a new one is created. */
  maxConversations: 50,
  /** Conversations not used for this long are dropped when a new one is created. */
  retentionDays: 90,
  /** Mirrors the migration: 200 messages (100 turns) per conversation. */
  maxMessages: 200,
  maxTitleChars: 80,
  maxMessageChars: 8_000,
  maxListed: 50,
} as const

const SAFE_PROPOSAL_KINDS: ReadonlySet<string> = new Set(['pause_workflow', 'set_variable', 'update_schedule', 'remember_note'])

export interface ProposalSummary { kind: JarvisActionKind; title: string }

export interface ConversationSummary {
  id: string
  projectId: string | null
  title: string
  messageCount: number
  createdAt: string
  updatedAt: string
}

export interface StoredMessage {
  seq: number
  role: 'user' | 'assistant'
  content: string
  proposals: ProposalSummary[] | null
  createdAt: string
}

export interface ConversationView extends ConversationSummary { messages: StoredMessage[] }

export class ConversationError extends Error {
  constructor(message: string, readonly code: 'NOT_FOUND' | 'FULL' | 'UNAVAILABLE') {
    super(message)
    this.name = 'ConversationError'
  }
}

export interface NewMessage { seq: number; role: 'user' | 'assistant'; content: string; proposals: ProposalSummary[] | null }

/** The database operations the service needs. Replaced in tests; the real one is below. */
export interface ConversationStore {
  list(orgId: string, userId: string, limit: number): Promise<ConversationSummary[]>
  get(orgId: string, userId: string, id: string): Promise<ConversationSummary | null>
  messages(conversationId: string, opts: { limit: number; newestFirst: boolean }): Promise<StoredMessage[]>
  create(row: { orgId: string; userId: string; projectId: string | null; title: string }): Promise<ConversationSummary>
  maxSeq(conversationId: string): Promise<number>
  /** 'conflict' when another request already used one of the sequence numbers. */
  insertMessages(conversationId: string, messages: NewMessage[]): Promise<'ok' | 'conflict'>
  touch(orgId: string, userId: string, id: string, messageCount: number): Promise<void>
  remove(orgId: string, userId: string, id: string): Promise<boolean>
  removeAll(orgId: string, userId: string): Promise<number>
  /** Drops stale conversations and anything beyond `keep` (newest first), never the protected one. */
  prune(orgId: string, userId: string, opts: { keep: number; olderThanIso: string; protectId: string }): Promise<number>
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** Message text as it is stored: secret-looking values scrubbed, trimmed and capped. */
export function scrubMessageText(text: string): string {
  return redactSecrets(String(text ?? '')).trim().slice(0, LAYPILOT_CONVERSATION_LIMITS.maxMessageChars)
}

/** One line, scrubbed, for the history list. */
export function conversationTitle(firstUserMessage: string): string {
  const oneLine = scrubMessageText(firstUserMessage).replace(/\s+/g, ' ').trim()
  const max = LAYPILOT_CONVERSATION_LIMITS.maxTitleChars
  if (!oneLine) return 'New conversation'
  return oneLine.length > max ? `${oneLine.slice(0, max - 1).trimEnd()}…` : oneLine
}

/** Only the kind and title survive; the signed token and every other field are dropped. */
export function summarizeProposals(proposals: ReadonlyArray<Pick<JarvisProposal, 'kind' | 'title'>>): ProposalSummary[] | null {
  const out: ProposalSummary[] = []
  for (const proposal of proposals.slice(0, 5)) {
    if (proposal.kind !== 'run_workflow' && proposal.kind !== 'build_workflow' && proposal.kind !== 'edit_workflow' && !SAFE_PROPOSAL_KINDS.has(String(proposal.kind))) continue
    out.push({ kind: proposal.kind, title: scrubMessageText(proposal.title).slice(0, 200) || 'Action' })
  }
  return out.length ? out : null
}

export interface SaveTurnInput {
  orgId: string
  userId: string
  /** Null starts a new conversation. */
  conversationId: string | null
  projectId: string | null
  userMessage: string
  reply: string
  proposals: ReadonlyArray<Pick<JarvisProposal, 'kind' | 'title'>>
}

export async function saveTurn(store: ConversationStore, input: SaveTurnInput, now: () => number = Date.now): Promise<{ conversationId: string; created: boolean }> {
  const userText = scrubMessageText(input.userMessage)
  const replyText = scrubMessageText(input.reply)
  if (!userText || !replyText) throw new ConversationError('Nothing to save.', 'UNAVAILABLE')
  const proposals = summarizeProposals(input.proposals)

  let conversation: ConversationSummary
  let created = false
  if (input.conversationId) {
    const existing = await store.get(input.orgId, input.userId, input.conversationId)
    if (!existing) throw new ConversationError('Conversation not found.', 'NOT_FOUND')
    conversation = existing
  } else {
    conversation = await store.create({ orgId: input.orgId, userId: input.userId, projectId: input.projectId, title: conversationTitle(input.userMessage) })
    created = true
  }

  try {
    // Two writers (two tabs) can race for the same sequence numbers; the unique constraint refuses the loser,
    // which re-reads the end of the conversation and tries again.
    for (let attempt = 0; attempt < 3; attempt++) {
      const last = await store.maxSeq(conversation.id)
      if (last + 2 > LAYPILOT_CONVERSATION_LIMITS.maxMessages) throw new ConversationError('This conversation is full. Start a new one.', 'FULL')
      const outcome = await store.insertMessages(conversation.id, [
        { seq: last + 1, role: 'user', content: userText, proposals: null },
        { seq: last + 2, role: 'assistant', content: replyText, proposals },
      ])
      if (outcome === 'ok') {
        await store.touch(input.orgId, input.userId, conversation.id, last + 2)
        if (created) {
          const olderThanIso = new Date(now() - LAYPILOT_CONVERSATION_LIMITS.retentionDays * 86_400_000).toISOString()
          // Housekeeping must never fail the save.
          await store.prune(input.orgId, input.userId, { keep: LAYPILOT_CONVERSATION_LIMITS.maxConversations, olderThanIso, protectId: conversation.id }).catch(() => 0)
        }
        return { conversationId: conversation.id, created }
      }
    }
    throw new ConversationError('Could not save the conversation. Try again.', 'UNAVAILABLE')
  } catch (error) {
    // Do not leave an empty conversation behind when the first turn could not be saved.
    if (created) await store.remove(input.orgId, input.userId, conversation.id).catch(() => false)
    throw error
  }
}

export async function listConversations(store: ConversationStore, orgId: string, userId: string): Promise<ConversationSummary[]> {
  return store.list(orgId, userId, LAYPILOT_CONVERSATION_LIMITS.maxListed)
}

export async function getConversation(store: ConversationStore, orgId: string, userId: string, id: string): Promise<ConversationView | null> {
  const conversation = await store.get(orgId, userId, id)
  if (!conversation) return null
  const messages = await store.messages(id, { limit: LAYPILOT_CONVERSATION_LIMITS.maxMessages, newestFirst: false })
  return { ...conversation, messages }
}

/**
 * The earlier turns the model sees when a saved conversation continues. They come from the database, not
 * from the browser, so a tampered client cannot rewrite what was said. Returns null when the conversation is
 * not this person's in this organization.
 */
export async function loadHistoryForModel(store: ConversationStore, orgId: string, userId: string, id: string, maxTurns: number): Promise<JarvisHistoryTurn[] | null> {
  const conversation = await store.get(orgId, userId, id)
  if (!conversation) return null
  const rows = await store.messages(id, { limit: Math.max(1, maxTurns), newestFirst: true })
  return rows.slice().sort((a, b) => a.seq - b.seq).map(row => ({ role: row.role, content: row.content }))
}

export async function deleteConversation(store: ConversationStore, orgId: string, userId: string, id: string): Promise<boolean> {
  return store.remove(orgId, userId, id)
}

export async function deleteAllConversations(store: ConversationStore, orgId: string, userId: string): Promise<number> {
  return store.removeAll(orgId, userId)
}

// ─── Supabase store ────────────────────────────────────────────────────────────────

const CONVERSATION_COLUMNS = 'id,project_id,title,message_count,created_at,updated_at'

function toSummary(row: Record<string, unknown>): ConversationSummary {
  return {
    id: String(row.id),
    projectId: typeof row.project_id === 'string' ? row.project_id : null,
    title: String(row.title ?? ''),
    messageCount: Number(row.message_count) || 0,
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
  }
}

function toProposals(value: unknown): ProposalSummary[] | null {
  if (!Array.isArray(value)) return null
  const out: ProposalSummary[] = []
  for (const item of value) {
    if (!isRecord(item)) continue
    if (item.kind !== 'run_workflow' && item.kind !== 'build_workflow' && item.kind !== 'edit_workflow' && !SAFE_PROPOSAL_KINDS.has(String(item.kind))) continue
    out.push({ kind: item.kind as JarvisActionKind, title: typeof item.title === 'string' ? item.title.slice(0, 200) : 'Action' })
  }
  return out.length ? out : null
}

function toMessage(row: Record<string, unknown>): StoredMessage {
  return {
    seq: Number(row.seq),
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: String(row.content ?? ''),
    proposals: toProposals(row.proposals),
    createdAt: new Date(String(row.created_at)).toISOString(),
  }
}

export const supabaseConversationStore: ConversationStore = {
  async list(orgId, userId, limit) {
    const { data, error } = await supabaseAdmin.from(TABLES.laypilot_conversations).select(CONVERSATION_COLUMNS)
      .eq('org_id', orgId).eq('user_id', userId).order('updated_at', { ascending: false }).limit(limit)
    if (error) throw new ConversationError('Failed to load conversations', 'UNAVAILABLE')
    return ((data || []) as Record<string, unknown>[]).map(toSummary)
  },
  async get(orgId, userId, id) {
    const { data, error } = await supabaseAdmin.from(TABLES.laypilot_conversations).select(CONVERSATION_COLUMNS)
      .eq('id', id).eq('org_id', orgId).eq('user_id', userId).maybeSingle()
    if (error) throw new ConversationError('Failed to load the conversation', 'UNAVAILABLE')
    return data ? toSummary(data as Record<string, unknown>) : null
  },
  async messages(conversationId, opts) {
    const { data, error } = await supabaseAdmin.from(TABLES.laypilot_messages).select('seq,role,content,proposals,created_at')
      .eq('conversation_id', conversationId).order('seq', { ascending: !opts.newestFirst }).limit(opts.limit)
    if (error) throw new ConversationError('Failed to load messages', 'UNAVAILABLE')
    return ((data || []) as Record<string, unknown>[]).map(toMessage)
  },
  async create(row) {
    const { data, error } = await supabaseAdmin.from(TABLES.laypilot_conversations)
      .insert({ org_id: row.orgId, user_id: row.userId, project_id: row.projectId, title: row.title, message_count: 0 })
      .select(CONVERSATION_COLUMNS).single()
    if (error || !data) throw new ConversationError('Failed to create the conversation', 'UNAVAILABLE')
    return toSummary(data as Record<string, unknown>)
  },
  async maxSeq(conversationId) {
    const { data, error } = await supabaseAdmin.from(TABLES.laypilot_messages).select('seq')
      .eq('conversation_id', conversationId).order('seq', { ascending: false }).limit(1)
    if (error) throw new ConversationError('Failed to read the conversation', 'UNAVAILABLE')
    const first = ((data || []) as Record<string, unknown>[])[0]
    return first ? Number(first.seq) || 0 : 0
  },
  async insertMessages(conversationId, messages) {
    const { error } = await supabaseAdmin.from(TABLES.laypilot_messages)
      .insert(messages.map(message => ({ conversation_id: conversationId, seq: message.seq, role: message.role, content: message.content, proposals: message.proposals })))
    if (!error) return 'ok'
    // 23505 = unique_violation on (conversation_id, seq): another request got there first.
    if ((error as { code?: string }).code === '23505') return 'conflict'
    throw new ConversationError('Failed to save the messages', 'UNAVAILABLE')
  },
  async touch(orgId, userId, id, messageCount) {
    const { error } = await supabaseAdmin.from(TABLES.laypilot_conversations)
      .update({ message_count: messageCount, updated_at: new Date().toISOString() })
      .eq('id', id).eq('org_id', orgId).eq('user_id', userId)
    if (error) throw new ConversationError('Failed to update the conversation', 'UNAVAILABLE')
  },
  async remove(orgId, userId, id) {
    const { data, error } = await supabaseAdmin.from(TABLES.laypilot_conversations).delete()
      .eq('id', id).eq('org_id', orgId).eq('user_id', userId).select('id')
    if (error) throw new ConversationError('Failed to delete the conversation', 'UNAVAILABLE')
    return Array.isArray(data) && data.length > 0
  },
  async removeAll(orgId, userId) {
    const { data, error } = await supabaseAdmin.from(TABLES.laypilot_conversations).delete()
      .eq('org_id', orgId).eq('user_id', userId).select('id')
    if (error) throw new ConversationError('Failed to delete conversations', 'UNAVAILABLE')
    return Array.isArray(data) ? data.length : 0
  },
  async prune(orgId, userId, opts) {
    let removed = 0
    const stale = await supabaseAdmin.from(TABLES.laypilot_conversations).delete()
      .eq('org_id', orgId).eq('user_id', userId).lt('updated_at', opts.olderThanIso).neq('id', opts.protectId).select('id')
    if (!stale.error && Array.isArray(stale.data)) removed += stale.data.length
    // Newest first; everything past `keep` goes. The page is bounded, so a backlog clears over a few creations.
    const { data: ranked } = await supabaseAdmin.from(TABLES.laypilot_conversations).select('id')
      .eq('org_id', orgId).eq('user_id', userId).order('updated_at', { ascending: false }).range(opts.keep, opts.keep + 199)
    const extra = ((ranked || []) as Record<string, unknown>[]).map(row => String(row.id)).filter(id => id !== opts.protectId)
    if (extra.length) {
      const overflow = await supabaseAdmin.from(TABLES.laypilot_conversations).delete()
        .eq('org_id', orgId).eq('user_id', userId).in('id', extra).select('id')
      if (!overflow.error && Array.isArray(overflow.data)) removed += overflow.data.length
    }
    return removed
  },
}
