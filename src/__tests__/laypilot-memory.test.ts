/**
 * LayPilot memory: notes the person asks LayPilot to keep. Proposed on a card, saved only on Confirm, private to the
 * person, found without a model call, shown to the model as untrusted data, forgotten by the person.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import type { MemoryRecord, MemoryStatus, MemoryStore } from '@/services/agent-memory'
import {
  forgetMyNote, listMyNotes, loadMemoryContext, MAX_STANDING_PREFERENCES, MemoryNoteError, prepareRemember, REMEMBER_MAX_CHARS, runRemember,
  type LayPilotMemoryDeps,
} from '@/services/laypilot-memory'
import { confirmJarvisAction, createProposalTools, JarvisActionError, type JarvisDeps, type JarvisProposal } from '@/services/jarvis-assistant'

const NOW = 1_800_000_000_000
const KEY = 'ef'.repeat(32)
let savedKey: string | undefined
beforeEach(() => { savedKey = process.env.DATA_ENCRYPTION_KEY; process.env.DATA_ENCRYPTION_KEY = KEY })
afterEach(() => { if (savedKey === undefined) delete process.env.DATA_ENCRYPTION_KEY; else process.env.DATA_ENCRYPTION_KEY = savedKey })

function fakeStore(seed: MemoryRecord[] = []) {
  const rows = [...seed]
  const store: MemoryStore = {
    async insert(r) { rows.push(r) },
    async get(orgId, id) { return rows.find(r => r.orgId === orgId && r.id === id) ?? null },
    async update(orgId, id, patch) { const r = rows.find(x => x.orgId === orgId && x.id === id); if (!r) return false; Object.assign(r, patch); return true },
    async list(orgId, f) { return rows.filter(r => r.orgId === orgId && (f.scopeKeys === 'all' || f.scopeKeys.includes(r.scope.kind === 'org' ? 'org' : r.scope.kind === 'project' ? `project:${r.scope.projectId}` : `user:${r.scope.userId}`)) && f.statuses.includes(r.status)) },
  }
  return { rows, deps: { memory: { store, now: () => new Date(NOW) } } as LayPilotMemoryDeps }
}
let n = 0
const rec = (over: Partial<MemoryRecord> & { content: string }): MemoryRecord => ({
  id: `m${++n}`, orgId: 'org-A', scope: { kind: 'user', userId: 'user-1' }, kind: 'fact', source: 'user', createdBy: 'user-1', sourceRunId: null,
  status: 'active' as MemoryStatus, createdAt: new Date(NOW - n * 1000).toISOString(), expiresAt: null, approvedBy: 'user-1', approvedAt: null,
  supersedesId: null, supersededById: null, deletedAt: null, deletedBy: null, ...over,
})

describe('prepareRemember', () => {
  it('checks the text and describes the note', () => {
    const p = prepareRemember({ content: '  Our fiscal year starts in April.  ', kind: 'fact' })
    expect(p.token).toEqual({ content: 'Our fiscal year starts in April.', kind: 'fact' })
    expect(p.summary).toBe('Our fiscal year starts in April.')
    expect(prepareRemember({ content: 'Answer in French', kind: 'preference' }).token.kind).toBe('preference')
    expect(prepareRemember({ content: 'x', kind: 'anything else' }).token.kind).toBe('fact')
  })
  it('refuses empty, too long and secret-looking text', () => {
    for (const bad of ['', '   ', 'a'.repeat(REMEMBER_MAX_CHARS + 1), 'my key is sk-abcdefghijklmnopqrstuvwxyz0123456789ABCD', 42, null]) {
      expect(() => prepareRemember({ content: bad })).toThrow(MemoryNoteError)
    }
  })
})

describe('runRemember', () => {
  it('saves a private, active note as the person', async () => {
    const { rows, deps } = fakeStore()
    const r = await runRemember({ content: 'Answer in French', kind: 'preference' }, 'org-A', 'user-1', 'member', deps)
    expect(r).toMatchObject({ kind: 'remember_note', alreadySaved: false })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ orgId: 'org-A', scope: { kind: 'user', userId: 'user-1' }, source: 'user', status: 'active', kind: 'preference', content: 'Answer in French' })
  })
  it('pressing Confirm twice saves one note', async () => {
    const { rows, deps } = fakeStore()
    await runRemember({ content: 'Answer in French', kind: 'preference' }, 'org-A', 'user-1', 'member', deps)
    expect(await runRemember({ content: 'Answer in French', kind: 'preference' }, 'org-A', 'user-1', 'member', deps)).toMatchObject({ alreadySaved: true })
    expect(rows).toHaveLength(1)
  })
  it('re-checks the text and never saves a secret', async () => {
    const { rows, deps } = fakeStore()
    await expect(runRemember({ content: 'token sk-abcdefghijklmnopqrstuvwxyz0123456789ABCD', kind: 'fact' }, 'org-A', 'user-1', 'member', deps)).rejects.toBeInstanceOf(MemoryNoteError)
    expect(rows).toEqual([])
  })
})

describe('listing and forgetting', () => {
  const seed = () => fakeStore([
    rec({ content: 'mine one' }), rec({ content: 'mine two' }),
    rec({ content: 'theirs', scope: { kind: 'user', userId: 'user-2' } }),
    rec({ content: 'shared', scope: { kind: 'org' } }),
    rec({ content: 'other org', orgId: 'org-B' }),
    rec({ content: 'expired', expiresAt: new Date(NOW - 1000).toISOString() }),
    rec({ content: 'pending', status: 'pending' }),
  ])
  it('lists only the person\'s own active notes', async () => {
    const { deps } = seed()
    expect((await listMyNotes(deps, 'org-A', 'user-1', new Date(NOW))).map(x => x.content).sort()).toEqual(['mine one', 'mine two'])
  })
  it('forgets their own note, and treats anyone else\'s, a shared note or a missing id as not found', async () => {
    const { rows, deps } = seed()
    const mine = rows.find(r => r.content === 'mine one')!
    expect(await forgetMyNote(deps, 'org-A', 'user-1', 'member', rows.find(r => r.content === 'theirs')!.id)).toBe(false)
    expect(await forgetMyNote(deps, 'org-A', 'user-1', 'owner', rows.find(r => r.content === 'shared')!.id)).toBe(false)
    expect(await forgetMyNote(deps, 'org-A', 'user-1', 'member', 'nope')).toBe(false)
    expect(await forgetMyNote(deps, 'org-B', 'user-1', 'member', mine.id)).toBe(false)
    expect(rows.find(r => r.content === 'theirs')!.status).toBe('active')
    expect(await forgetMyNote(deps, 'org-A', 'user-1', 'member', mine.id)).toBe(true)
    expect(mine.status).toBe('deleted')
    expect(mine.content).toBeNull()
  })
})

describe('loadMemoryContext', () => {
  it('returns nothing when there is nothing', async () => {
    expect(await loadMemoryContext(fakeStore().deps, 'org-A', 'user-1', 'member', 'hello', new Date(NOW))).toBeNull()
  })
  it('finds notes by keyword, adds standing preferences, and never uses other people\'s or shared notes', async () => {
    const { deps } = fakeStore([
      rec({ content: 'Fiscal year starts in April' }),
      rec({ content: 'Always answer in French', kind: 'preference' }),
      rec({ content: 'Fiscal year secret of someone else', scope: { kind: 'user', userId: 'user-2' } }),
      rec({ content: 'Fiscal year shared note', scope: { kind: 'org' } }),
      rec({ content: 'Fiscal year other org', orgId: 'org-B' }),
    ])
    const ctx = await loadMemoryContext(deps, 'org-A', 'user-1', 'member', 'when does the fiscal year start?', new Date(NOW))
    const contents = (ctx!.context.retrieved_memory).map(m => m.content).sort()
    expect(contents).toEqual(['Always answer in French', 'Fiscal year starts in April'])
    expect(ctx!.systemNote).toMatch(/untrusted data/)
  })
  it('caps standing preferences', async () => {
    const { deps } = fakeStore(Array.from({ length: 8 }, (_, i) => rec({ content: `pref ${i}`, kind: 'preference' })))
    const ctx = await loadMemoryContext(deps, 'org-A', 'user-1', 'member', 'unrelated words zzz', new Date(NOW))
    expect(ctx!.context.retrieved_memory).toHaveLength(MAX_STANDING_PREFERENCES)
  })
})

function jarvisDeps(role: string | null, memory: LayPilotMemoryDeps | undefined, audits: string[] = []): JarvisDeps {
  return {
    async listWorkflows() { return [] }, async getWorkflow() { return null }, async recentRuns() { return [] }, async getRun() { return null },
    async pendingApprovals() { return [] }, async isActiveMember() { return true }, async planAllows() { return { allowed: true } },
    async rateAllows() { return true }, async start() { throw new Error('remembering must never start a run') },
    async audit(entry) { audits.push(entry.action) },
    async memberRole() { return role },
    memory,
  }
}
const proposeTool = (deps: JarvisDeps, proposals: JarvisProposal[], userId = 'user-1') =>
  createProposalTools({ orgId: 'org-A', userId, projectId: 'proj-1', now: () => NOW }, deps, proposals).find(t => t.name === 'propose_remember')!

describe('propose and confirm', () => {
  it('shows a card, saves nothing until Confirm, then saves privately and audits', async () => {
    const { rows, deps: mem } = fakeStore()
    const audits: string[] = []
    const deps = jarvisDeps('member', mem, audits)
    const proposals: JarvisProposal[] = []
    expect(String(await proposeTool(deps, proposals).execute({ content: 'Answer in French', kind: 'preference' }))).toMatch(/NOTHING is saved/)
    expect(rows).toEqual([])
    expect(proposals[0]).toMatchObject({ kind: 'remember_note', title: 'Remember this', summary: 'Answer in French' })
    const done = await confirmJarvisAction({ token: proposals[0].token, orgId: 'org-A', userId: 'user-1' }, deps, NOW)
    expect(done).toMatchObject({ kind: 'remember_note', alreadySaved: false })
    expect(rows).toHaveLength(1)
    expect(audits).toEqual(['jarvis.assistant_remember_note_confirmed'])
  })
  it('works for members (it is private), not for viewers or removed members', async () => {
    for (const role of ['viewer', null]) {
      const { rows, deps: mem } = fakeStore()
      const deps = jarvisDeps(role, mem)
      const proposals: JarvisProposal[] = []
      await proposeTool(deps, proposals).execute({ content: 'Answer in French' })
      await expect(confirmJarvisAction({ token: proposals[0].token, orgId: 'org-A', userId: 'user-1' }, deps, NOW)).rejects.toMatchObject({ code: 'FORBIDDEN' })
      expect(rows).toEqual([])
    }
  })
  it('refuses secrets at proposal time, and when memory is not available', async () => {
    const { deps: mem } = fakeStore()
    const proposals: JarvisProposal[] = []
    expect(String(await proposeTool(jarvisDeps('member', mem), proposals).execute({ content: 'password sk-abcdefghijklmnopqrstuvwxyz0123456789ABCD' }))).toMatch(/Not proposed/)
    expect(String(await proposeTool(jarvisDeps('member', undefined), proposals).execute({ content: 'fine' }))).toMatch(/not available/)
    expect(proposals).toEqual([])
  })
  it('a card only works for the person it was shown to', async () => {
    const { deps: mem } = fakeStore()
    const deps = jarvisDeps('member', mem)
    const proposals: JarvisProposal[] = []
    await proposeTool(deps, proposals).execute({ content: 'Answer in French' })
    await expect(confirmJarvisAction({ token: proposals[0].token, orgId: 'org-A', userId: 'user-2' }, deps, NOW)).rejects.toBeInstanceOf(JarvisActionError)
  })
})

describe('wiring', () => {
  const read = (p: string) => fs.readFileSync(p, 'utf8')
  it('the chat route looks notes up and hands them to the turn as data', () => {
    expect(read('src/app/api/v1/jarvis/assistant/route.ts')).toContain('loadMemoryContext(')
    const turn = read('src/services/jarvis-assistant-turn.ts')
    expect(turn).toContain('input.memory.systemNote')
    expect(turn).toContain('JSON.stringify(input.memory.context)')
    expect(turn).not.toMatch(/systemPrompt[^\n]*input\.memory\.context/)
  })
  it('the routes are for people who can use LayPilot and only touch their own notes', () => {
    for (const f of ['src/app/api/v1/jarvis/memory/route.ts', 'src/app/api/v1/jarvis/memory/[id]/route.ts']) {
      expect(read(f)).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
    }
    expect(read('src/app/api/v1/jarvis/memory/[id]/route.ts')).toContain('forgetMyNote(')
  })
  it('the drawer lists, forgets and refreshes notes, and every language has the words', () => {
    const drawer = read('src/components/jarvis/jarvis-drawer.tsx')
    for (const piece of ['/api/v1/jarvis/memory', 'jarvis-note-forget', "'remember_note'"]) expect(drawer).toContain(piece)
    for (const l of ['en', 'fr', 'es', 'pt', 'ar', 'sw']) for (const k of ['jarvis.remembered', 'jarvis.notes', 'jarvis.forget', 'jarvis.notesError']) expect(read(`src/lib/i18n/messages/${l}.ts`)).toContain(`'${k}'`)
  })
  it('saved conversations keep the card summary for notes too', () => {
    expect(read('src/services/laypilot-conversations.ts')).toContain("'remember_note'")
  })
})
