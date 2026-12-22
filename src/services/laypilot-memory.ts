import { redactSecrets } from '@/lib/redaction'
import {
  buildMemoryContext, createMemory, deleteMemory, retrieveMemories,
  type MemoryActor, type MemoryDeps, type MemoryKind, type RetrievedMemory,
} from '@/services/agent-memory'
import { SupabaseMemoryStore } from '@/services/agent-memory-supabase-store'

/**
 * LayPilot memory: short notes a person asks LayPilot to keep ("answer in French", "our fiscal year starts in April").
 *
 * It is the existing governed memory store (agent_memories), used only in the person's PRIVATE scope, so:
 *   - nothing is saved unless the person presses Confirm on a card showing the exact text (LayPilot only proposes);
 *   - a note is visible to that person only, listed and forgotten by them in the drawer, erased with their account;
 *   - credentials are refused, and retrieved notes reach the model as untrusted data, never as instructions.
 * No model call is made to save or find a note, so memory costs no AI budget. Finding notes is keyword matching plus the
 * person's standing preferences.
 */

export const REMEMBER_MAX_CHARS = 500
export const MAX_STANDING_PREFERENCES = 3
export const MAX_LISTED_NOTES = 100

export class MemoryNoteError extends Error {
  constructor(message: string, readonly code: 'INVALID' | 'NOT_FOUND' | 'CONFLICT' | 'UNAVAILABLE') {
    super(message)
    this.name = 'MemoryNoteError'
  }
}

export interface RememberToken { content: string; kind: 'fact' | 'preference' }
export interface NoteView { id: string; content: string; kind: MemoryKind; createdAt: string }

const oneBlock = (text: string) => text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u2028\u2029]+/g, ' ').trim()

/** Checks a request to remember something. Throws MemoryNoteError with a sentence the model can act on. */
export function prepareRemember(raw: { content: unknown; kind?: unknown }): { token: RememberToken; title: string; summary: string; steps: string[]; warnings: string[] } {
  const content = typeof raw.content === 'string' ? oneBlock(raw.content) : ''
  if (!content) throw new MemoryNoteError('Say what to remember.', 'INVALID')
  if (content.length > REMEMBER_MAX_CHARS) throw new MemoryNoteError(`Keep it under ${REMEMBER_MAX_CHARS} characters.`, 'INVALID')
  if (redactSecrets(content) !== content) throw new MemoryNoteError('That looks like a password, key or token. LayPilot never remembers those: a person adds connections on the Connections page.', 'INVALID')
  const kind = raw.kind === 'preference' ? 'preference' : 'fact'
  return {
    token: { content, kind },
    title: 'Remember this',
    summary: content,
    steps: ['Saved privately for you in this organization. Nobody else can see it.', 'You can see and forget it in LayPilot at any time.'],
    warnings: [],
  }
}

export interface LayPilotMemoryDeps { memory: MemoryDeps }
export const realLayPilotMemoryDeps = (): LayPilotMemoryDeps => ({ memory: { store: new SupabaseMemoryStore() } })

const actorOf = (orgId: string, userId: string, role: string | null): MemoryActor => ({ orgId, userId, role: role === 'owner' || role === 'admin' ? role : 'member', accessibleProjectIds: [] })

/** Saves the note the person confirmed, in their private scope. Pressing Confirm twice saves it once. */
export async function runRemember(token: RememberToken, orgId: string, userId: string, role: string | null, deps: LayPilotMemoryDeps): Promise<{ kind: 'remember_note'; noteId: string; alreadySaved: boolean }> {
  const actor = actorOf(orgId, userId, role)
  const clean = prepareRemember(token)
  try {
    const existing = await deps.memory.store.list(orgId, { scopeKeys: [`user:${userId}`], statuses: ['active'] })
    const same = existing.find(r => r.content === clean.token.content)
    if (same) return { kind: 'remember_note', noteId: same.id, alreadySaved: true }
    const result = await createMemory(deps.memory, actor, { scope: { kind: 'user', userId }, content: clean.token.content, kind: clean.token.kind, source: 'user' })
    if (!result.ok) {
      if (result.code === 'MEMORY_LIMIT') throw new MemoryNoteError('LayPilot is already holding as many notes as it can for you. Forget some first.', 'CONFLICT')
      throw new MemoryNoteError(result.message, 'INVALID')
    }
    return { kind: 'remember_note', noteId: result.record.id, alreadySaved: false }
  } catch (error) {
    if (error instanceof MemoryNoteError) throw error
    throw new MemoryNoteError('Could not save the note. Try again.', 'UNAVAILABLE')
  }
}

/** The person's own active notes, newest first. */
export async function listMyNotes(deps: LayPilotMemoryDeps, orgId: string, userId: string, now = new Date()): Promise<NoteView[]> {
  const rows = await deps.memory.store.list(orgId, { scopeKeys: [`user:${userId}`], statuses: ['active'] })
  return rows
    .filter(r => r.orgId === orgId && r.scope.kind === 'user' && r.scope.userId === userId && r.content !== null && !(r.expiresAt && Date.parse(r.expiresAt) <= now.getTime()))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, MAX_LISTED_NOTES)
    .map(r => ({ id: r.id, content: r.content as string, kind: r.kind, createdAt: r.createdAt }))
}

/** Forgets one of the person's own notes. Someone else's id, or a shared note, looks exactly like a missing one. */
export async function forgetMyNote(deps: LayPilotMemoryDeps, orgId: string, userId: string, role: string | null, id: string): Promise<boolean> {
  const record = await deps.memory.store.get(orgId, id)
  if (!record || record.orgId !== orgId || record.scope.kind !== 'user' || record.scope.userId !== userId) return false
  const result = await deleteMemory(deps.memory, actorOf(orgId, userId, role), id)
  return result.ok
}

/**
 * What to show the model for this message: notes that match it, plus the person's latest standing preferences.
 * Returns null when there is nothing. Only the person's private notes are used; shared notes are never pulled in.
 */
export async function loadMemoryContext(deps: LayPilotMemoryDeps, orgId: string, userId: string, role: string | null, message: string, now = new Date()): Promise<ReturnType<typeof buildMemoryContext> | null> {
  const actor = actorOf(orgId, userId, role)
  const matched = await retrieveMemories({ ...deps.memory, now: () => now }, actor, { query: message, limit: 5 })
  const entries: RetrievedMemory[] = matched.entries.filter(e => e.scope.kind === 'user' && e.scope.userId === userId)
  const have = new Set(entries.map(e => e.id))
  const standing = (await listMyNotes(deps, orgId, userId, now)).filter(n => n.kind === 'preference' && !have.has(n.id)).slice(0, MAX_STANDING_PREFERENCES)
  for (const n of standing) entries.push({ id: n.id, scope: { kind: 'user', userId }, kind: n.kind, content: n.content, source: 'user', savedAt: n.createdAt })
  return entries.length === 0 ? null : buildMemoryContext(entries)
}
