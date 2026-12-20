/**
 * Saved LayPilot (internal name: jarvis) conversations: one person, one organization, secrets scrubbed,
 * tokens never stored, bounded size, and a store that refuses anyone else's id.
 */
import { describe, expect, it } from 'bun:test'
import {
  ConversationError, LAYPILOT_CONVERSATION_LIMITS, conversationTitle, deleteAllConversations, deleteConversation, getConversation,
  listConversations, loadHistoryForModel, saveTurn, scrubMessageText, summarizeProposals,
  type ConversationStore, type ConversationSummary, type NewMessage, type StoredMessage,
} from '@/services/laypilot-conversations'

interface Row extends ConversationSummary { orgId: string; userId: string }

/** An in-memory store that enforces what the database enforces: ownership filters and unique sequence numbers. */
function fakeStore(opts: { conflictFirstInsert?: boolean; failInsert?: boolean; failPrune?: boolean } = {}) {
  const conversations = new Map<string, Row>()
  const messages = new Map<string, StoredMessage[]>()
  const calls = { prune: [] as Array<{ keep: number; olderThanIso: string; protectId: string }>, inserts: 0, removed: [] as string[] }
  let seq = 0
  let conflictLeft = opts.conflictFirstInsert ? 1 : 0

  const store: ConversationStore = {
    async list(orgId, userId, limit) {
      return [...conversations.values()].filter(c => c.orgId === orgId && c.userId === userId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit)
    },
    async get(orgId, userId, id) {
      const c = conversations.get(id)
      return c && c.orgId === orgId && c.userId === userId ? c : null
    },
    async messages(id, o) {
      const rows = (messages.get(id) ?? []).slice().sort((a, b) => (o.newestFirst ? b.seq - a.seq : a.seq - b.seq))
      return rows.slice(0, o.limit)
    },
    async create(row) {
      const id = `conv-${++seq}`
      const now = new Date(1_800_000_000_000 + seq * 1000).toISOString()
      const c: Row = { id, orgId: row.orgId, userId: row.userId, projectId: row.projectId, title: row.title, messageCount: 0, createdAt: now, updatedAt: now }
      conversations.set(id, c)
      return c
    },
    async maxSeq(id) { return Math.max(0, ...(messages.get(id) ?? []).map(m => m.seq)) },
    async insertMessages(id, batch: NewMessage[]) {
      calls.inserts++
      if (opts.failInsert) throw new ConversationError('boom', 'UNAVAILABLE')
      if (conflictLeft > 0) { conflictLeft--; return 'conflict' }
      const existing = messages.get(id) ?? []
      if (batch.some(m => existing.some(e => e.seq === m.seq))) return 'conflict'
      messages.set(id, [...existing, ...batch.map(m => ({ ...m, createdAt: new Date().toISOString() }))])
      return 'ok'
    },
    async touch(orgId, userId, id, messageCount) {
      const c = conversations.get(id)
      if (c && c.orgId === orgId && c.userId === userId) { c.messageCount = messageCount; c.updatedAt = new Date(1_800_000_000_000 + (++seq) * 1000).toISOString() }
    },
    async remove(orgId, userId, id) {
      const c = conversations.get(id)
      if (!c || c.orgId !== orgId || c.userId !== userId) return false
      conversations.delete(id); messages.delete(id); calls.removed.push(id)
      return true
    },
    async removeAll(orgId, userId) {
      let n = 0
      for (const [id, c] of conversations) if (c.orgId === orgId && c.userId === userId) { conversations.delete(id); messages.delete(id); n++ }
      return n
    },
    async prune(_orgId, _userId, o) {
      calls.prune.push(o)
      if (opts.failPrune) throw new Error('prune down')
      return 0
    },
  }
  return { store, conversations, messages, calls }
}

const A = { orgId: 'org-A', userId: 'user-1' }
const turn = (over: Partial<Parameters<typeof saveTurn>[1]> = {}) => ({
  ...A, conversationId: null, projectId: 'proj-1', userMessage: 'What failed today?', reply: 'Two runs failed.', proposals: [], ...over,
})

describe('what gets stored', () => {
  it('scrubs secret-looking values from messages and from the title', async () => {
    const { store, messages, conversations } = fakeStore()
    const secret = 'Use key sk-abcdefghijklmnopqrstuvwxyz123456 and Bearer abcdef123456.token here'
    await saveTurn(store, turn({ userMessage: secret, reply: 'Done with sk-abcdefghijklmnopqrstuvwxyz123456' }))
    const [id] = [...conversations.keys()]
    const stored = messages.get(id)!
    expect(stored[0].content).not.toContain('sk-abcdef')
    expect(stored[0].content).not.toContain('abcdef123456.token')
    expect(stored[1].content).not.toContain('sk-abcdef')
    expect(conversations.get(id)!.title).not.toContain('sk-abcdef')
    expect(scrubMessageText('x'.repeat(20_000)).length).toBe(LAYPILOT_CONVERSATION_LIMITS.maxMessageChars)
  })

  it('keeps only the kind and title of a proposal, never the signed token or anything else', async () => {
    const proposals = [
      { kind: 'run_workflow' as const, title: 'Run Daily report', token: 'SIGNED.TOKEN', summary: 'secret detail', warnings: ['w'] },
      { kind: 'something_else' as never, title: 'Not a real action' },
    ]
    const summary = summarizeProposals(proposals)
    expect(summary).toEqual([{ kind: 'run_workflow', title: 'Run Daily report' }])
    const { store, messages } = fakeStore()
    await saveTurn(store, turn({ proposals }))
    const assistant = [...messages.values()][0][1]
    expect(JSON.stringify(assistant)).not.toContain('SIGNED.TOKEN')
    expect(JSON.stringify(assistant)).not.toContain('secret detail')
    expect(summarizeProposals([])).toBeNull()
  })

  it('titles are one short line', () => {
    expect(conversationTitle('  What\n failed   today?  ')).toBe('What failed today?')
    const long = conversationTitle('a'.repeat(300))
    expect(long.length).toBeLessThanOrEqual(LAYPILOT_CONVERSATION_LIMITS.maxTitleChars)
    expect(long.endsWith('…')).toBe(true)
    expect(conversationTitle('   ')).toBe('New conversation')
  })
})

describe('saving a turn', () => {
  it('creates a conversation with the turn in order, then tidies old ones without ever failing the save', async () => {
    const { store, messages, conversations, calls } = fakeStore({ failPrune: true })
    const saved = await saveTurn(store, turn(), () => 1_800_000_000_000)
    expect(saved.created).toBe(true)
    expect(messages.get(saved.conversationId)!.map(m => [m.seq, m.role])).toEqual([[1, 'user'], [2, 'assistant']])
    expect(conversations.get(saved.conversationId)!.messageCount).toBe(2)
    expect(calls.prune).toHaveLength(1)
    expect(calls.prune[0].keep).toBe(LAYPILOT_CONVERSATION_LIMITS.maxConversations)
    expect(calls.prune[0].protectId).toBe(saved.conversationId)
    expect(Date.parse(calls.prune[0].olderThanIso)).toBe(1_800_000_000_000 - LAYPILOT_CONVERSATION_LIMITS.retentionDays * 86_400_000)
  })

  it('continues a conversation with the next sequence numbers and does not prune again', async () => {
    const { store, messages, calls } = fakeStore()
    const first = await saveTurn(store, turn())
    const second = await saveTurn(store, turn({ conversationId: first.conversationId, userMessage: 'And yesterday?', reply: 'One run.' }))
    expect(second).toEqual({ conversationId: first.conversationId, created: false })
    expect(messages.get(first.conversationId)!.map(m => m.seq)).toEqual([1, 2, 3, 4])
    expect(calls.prune).toHaveLength(1)
  })

  it("will not write into someone else's conversation: it looks exactly like a missing one", async () => {
    const { store, messages } = fakeStore()
    const mine = await saveTurn(store, turn())
    await expect(saveTurn(store, turn({ userId: 'user-2', conversationId: mine.conversationId }))).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(saveTurn(store, turn({ orgId: 'org-B', conversationId: mine.conversationId }))).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(messages.get(mine.conversationId)).toHaveLength(2)
  })

  it('retries when two tabs race for the same sequence numbers', async () => {
    const { store, messages, calls } = fakeStore({ conflictFirstInsert: true })
    const saved = await saveTurn(store, turn())
    expect(calls.inserts).toBe(2)
    expect(messages.get(saved.conversationId)).toHaveLength(2)
  })

  it('stops at 200 messages with FULL and leaves the conversation as it was', async () => {
    const { store, messages } = fakeStore()
    const first = await saveTurn(store, turn())
    const full: StoredMessage[] = Array.from({ length: LAYPILOT_CONVERSATION_LIMITS.maxMessages - 1 }, (_, i) => ({ seq: i + 1, role: i % 2 ? 'assistant' : 'user', content: `m${i}`, proposals: null, createdAt: '' }))
    messages.set(first.conversationId, full)
    await expect(saveTurn(store, turn({ conversationId: first.conversationId }))).rejects.toMatchObject({ code: 'FULL' })
    expect(messages.get(first.conversationId)).toHaveLength(LAYPILOT_CONVERSATION_LIMITS.maxMessages - 1)
  })

  it('does not leave an empty conversation behind when the first save fails', async () => {
    const { store, conversations, calls } = fakeStore({ failInsert: true })
    await expect(saveTurn(store, turn())).rejects.toBeInstanceOf(ConversationError)
    expect(conversations.size).toBe(0)
    expect(calls.removed).toHaveLength(1)
  })

  it('refuses to save an empty turn', async () => {
    const { store, conversations } = fakeStore()
    await expect(saveTurn(store, turn({ reply: '   ' }))).rejects.toMatchObject({ code: 'UNAVAILABLE' })
    expect(conversations.size).toBe(0)
  })
})

describe('reading and deleting', () => {
  it('lists only my conversations in this organization, newest first', async () => {
    const { store } = fakeStore()
    const a = await saveTurn(store, turn({ userMessage: 'first' }))
    const b = await saveTurn(store, turn({ userMessage: 'second' }))
    await saveTurn(store, turn({ userId: 'user-2', userMessage: 'not mine' }))
    await saveTurn(store, turn({ orgId: 'org-B', userMessage: 'other org' }))
    const mine = await listConversations(store, A.orgId, A.userId)
    expect(mine.map(c => c.id)).toEqual([b.conversationId, a.conversationId])
    expect(mine.every(c => c.title !== 'not mine' && c.title !== 'other org')).toBe(true)
  })

  it('returns a conversation with its messages in order, and null for anyone else', async () => {
    const { store } = fakeStore()
    const saved = await saveTurn(store, turn())
    await saveTurn(store, turn({ conversationId: saved.conversationId, userMessage: 'again', reply: 'ok' }))
    const view = await getConversation(store, A.orgId, A.userId, saved.conversationId)
    expect(view!.messages.map(m => m.seq)).toEqual([1, 2, 3, 4])
    expect(await getConversation(store, A.orgId, 'user-2', saved.conversationId)).toBeNull()
    expect(await getConversation(store, 'org-B', A.userId, saved.conversationId)).toBeNull()
  })

  it('gives the model the most recent turns in order, from the server copy', async () => {
    const { store } = fakeStore()
    let id: string | null = null
    for (let i = 1; i <= 6; i++) id = (await saveTurn(store, turn({ conversationId: id, userMessage: `q${i}`, reply: `a${i}` }))).conversationId
    const history = await loadHistoryForModel(store, A.orgId, A.userId, id!, 4)
    expect(history).toEqual([{ role: 'user', content: 'q5' }, { role: 'assistant', content: 'a5' }, { role: 'user', content: 'q6' }, { role: 'assistant', content: 'a6' }])
    expect(await loadHistoryForModel(store, A.orgId, 'user-2', id!, 4)).toBeNull()
  })

  it('deletes one conversation only if it is mine, and clears only my own', async () => {
    const { store } = fakeStore()
    const mine1 = await saveTurn(store, turn())
    const mine2 = await saveTurn(store, turn())
    const theirs = await saveTurn(store, turn({ userId: 'user-2' }))
    expect(await deleteConversation(store, A.orgId, 'user-2', mine1.conversationId)).toBe(false)
    expect(await deleteConversation(store, A.orgId, A.userId, mine1.conversationId)).toBe(true)
    expect(await deleteConversation(store, A.orgId, A.userId, mine1.conversationId)).toBe(false)
    expect(await deleteAllConversations(store, A.orgId, A.userId)).toBe(1)
    expect(await getConversation(store, A.orgId, A.userId, mine2.conversationId)).toBeNull()
    expect(await getConversation(store, A.orgId, 'user-2', theirs.conversationId)).not.toBeNull()
  })
})
