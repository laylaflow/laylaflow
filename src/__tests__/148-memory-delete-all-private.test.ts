import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import { readFileSync } from 'node:fs'
import { ownPrivateNoteCount } from '@/lib/agent-memory-rows'
import { createMemoryTableFake } from './memory-db-fake'

// "Delete all my notes": the real route, real sign-in and membership checks, in-memory database.
// It erases only the caller's own private notes. Shared notes and other people's notes are never touched.

const tables: Tables = {}
let failMemory = false
const fake = createFakeDb(tables)
const memoryFake = createMemoryTableFake(tables, { fail: () => failMemory })
let auth: Awaited<ReturnType<typeof startSessionAuth>>
const original = { from: (supabaseAdmin as any).from }
type H = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
let LIST: { DELETE: H }

beforeAll(async () => {
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = (table: string) => (table === 'agent_memories' ? memoryFake.from() : fake.from(table))
  LIST = (await import('@/app/api/v1/ai/memory/route')) as unknown as typeof LIST
})
afterAll(() => { auth.stop(); (supabaseAdmin as any).from = original.from })

let counter = 0
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [], projects: [], audit_logs: [], api_tokens: [], agent_memories: [], agent_runs: [] })
  failMemory = false
})

async function signIn(role: 'owner' | 'admin' | 'member', orgId = 'org-a') {
  const userId = `bulk-user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: orgId, user_id: userId, status: 'active', role, email: `${userId}@example.com` })
  return { userId, token: await auth.mint(userId) }
}
const note = (id: string, over: Row): Row => ({
  id, org_id: 'org-a', scope_kind: 'user', project_id: null, user_id: null, kind: 'fact', content: `text of ${id}`, source: 'user', created_by: 'x',
  source_run_id: null, status: 'active', created_at: '2026-11-01T00:00:00.000Z', expires_at: null, approved_by: null, approved_at: null,
  supersedes_id: null, superseded_by_id: null, deleted_at: null, deleted_by: null, ...over,
})
const call = (token: string | null, body?: unknown) => LIST.DELETE(new NextRequest('https://app.test/api/v1/ai/memory', {
  method: 'DELETE', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}), { params: Promise.resolve({}) })
const CONFIRM = { confirm: 'delete-my-private-notes' }
const byId = (id: string) => tables.agent_memories.find(row => row.id === id)!

function seed(me: string, other: string) {
  tables.agent_memories.push(
    note('mine-active', { user_id: me }),
    note('mine-pending', { user_id: me, status: 'pending', source: 'agent' }),
    note('mine-old', { user_id: me, status: 'superseded', superseded_by_id: 'mine-active' }),
    note('mine-gone', { user_id: me, status: 'deleted', content: null, deleted_at: '2026-11-02T00:00:00.000Z', deleted_by: me }),
    note('org-note', { scope_kind: 'org' }),
    note('project-note', { scope_kind: 'project', project_id: 'proj-a' }),
    note('theirs', { user_id: other }),
    note('other-org-same-user-id', { org_id: 'org-b', user_id: me }),
  )
}

describe('delete all my private notes', () => {
  test('requires sign-in', async () => {
    expect((await call(null, CONFIRM)).status).toBe(401)
  })

  test('erases every private note of the caller (active, waiting and replaced) and nothing else', async () => {
    const me = await signIn('member'); const other = await signIn('member')
    seed(me.userId, other.userId)
    const res = await call(me.token, CONFIRM)
    expect(res.status).toBe(200)
    expect((await res.json()).data).toEqual({ deleted: true, erased: 3 })
    for (const id of ['mine-active', 'mine-pending', 'mine-old']) {
      expect(byId(id)).toMatchObject({ content: null, status: 'deleted', deleted_by: me.userId })
      expect(byId(id).deleted_at).toBeTruthy()
    }
    // Untouched: shared notes, someone else's private note, the same user id in another organization, and an already deleted tombstone.
    expect(byId('org-note')).toMatchObject({ content: 'text of org-note', status: 'active' })
    expect(byId('project-note')).toMatchObject({ content: 'text of project-note', status: 'active' })
    expect(byId('theirs')).toMatchObject({ content: 'text of theirs', status: 'active', deleted_by: null })
    expect(byId('other-org-same-user-id')).toMatchObject({ content: 'text of other-org-same-user-id', status: 'active' })
    expect(byId('mine-gone').deleted_at).toBe('2026-11-02T00:00:00.000Z')
  })

  test('an owner gets the same result: shared notes are still not erased', async () => {
    const owner = await signIn('owner'); const other = await signIn('member')
    seed(owner.userId, other.userId)
    expect((await (await call(owner.token, CONFIRM)).json()).data.erased).toBe(3)
    expect(byId('org-note').status).toBe('active')
  })

  test('without the exact confirmation nothing is erased', async () => {
    const me = await signIn('member'); const other = await signIn('member')
    seed(me.userId, other.userId)
    for (const body of [undefined, {}, { confirm: true }, { confirm: 'yes' }, [], 'delete-my-private-notes']) expect((await call(me.token, body)).status).toBe(400)
    expect(tables.agent_memories.filter(row => row.status === 'deleted')).toHaveLength(1)
    expect(byId('mine-active').content).toBe('text of mine-active')
  })

  test('asking again erases nothing more, and a person with no private notes gets zero', async () => {
    const me = await signIn('member'); const other = await signIn('member')
    seed(me.userId, other.userId)
    await call(me.token, CONFIRM)
    expect((await (await call(me.token, CONFIRM)).json()).data.erased).toBe(0)
    const nobody = await signIn('member')
    expect((await (await call(nobody.token, CONFIRM)).json()).data.erased).toBe(0)
  })

  test('is audited with a count and without any note text', async () => {
    const me = await signIn('member'); const other = await signIn('member')
    seed(me.userId, other.userId)
    await call(me.token, CONFIRM)
    const logs = tables.audit_logs.filter(row => row.resource_type === 'agent_memory')
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ action: 'memory.private_deleted_all', user_id: me.userId })
    expect(JSON.stringify(logs)).not.toContain('text of')
  })

  test('a failing store is an error, not a success', async () => {
    const me = await signIn('member')
    failMemory = true
    const res = await call(me.token, CONFIRM)
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toContain('database unavailable')
  })
})

describe('the button on the page', () => {
  const row = (kind: 'org' | 'user', userId: string, status: 'active' | 'pending' | 'superseded' | 'deleted') =>
    ({ scope: kind === 'org' ? { kind: 'org' as const } : { kind: 'user' as const, userId }, status })
  test('counts only my own private notes that are not already deleted', () => {
    const rows = [row('user', 'me', 'active'), row('user', 'me', 'pending'), row('user', 'me', 'superseded'), row('user', 'me', 'deleted'), row('user', 'them', 'active'), row('org', '', 'active')]
    expect(ownPrivateNoteCount(rows, 'me')).toBe(3)
    expect(ownPrivateNoteCount(rows, 'nobody')).toBe(0)
    expect(ownPrivateNoteCount(rows, null)).toBe(0)
  })
  test('the page asks first, sends the explicit confirmation, and the client can send a body with a delete', () => {
    const page = readFileSync('src/components/settings/agent-memory-page.tsx', 'utf8')
    expect(page).toContain("api.delete('/api/v1/ai/memory', { confirm: 'delete-my-private-notes' })")
    expect(page).toMatch(/window\.confirm\(`Delete all \$\{privateCount\}/)
    expect(page).toContain('Notes shared with your organization or a project are not affected.')
    expect(readFileSync('src/lib/api-client.ts', 'utf8')).toContain("request<T>(path, { method: 'DELETE', body: body ? JSON.stringify(body) : undefined })")
  })
})
