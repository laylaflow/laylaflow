import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { UpdateWorkflowSchema } from '@/lib/validations'
import { useAppStore } from '@/lib/store'

const realFetch = globalThis.fetch
type Call = { method: string; url: string; body: Record<string, unknown> | null }
let calls: Call[] = []
let storedVersion = 5
let storedDefinition = { nodes: [], edges: [], variables: [] }

function installServer() {
  calls = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = String(init?.method || 'GET')
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null
    calls.push({ method, url, body })
    const json = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } })
    if (method === 'PUT') {
      if (body?.baseVersion !== undefined && body.baseVersion !== storedVersion) {
        return json(409, { success: false, code: 'VERSION_CONFLICT', error: 'Someone else saved this workflow after you opened it.', currentVersion: storedVersion })
      }
      storedVersion += 1
      return json(200, { success: true, data: { id: 'wf-1', name: 'Flow', project_id: 'p1', is_active: false, is_valid: true, version: storedVersion, definition: body?.definition } })
    }
    return json(200, { success: true, data: { id: 'wf-1', version: storedVersion, definition: storedDefinition } })
  }) as typeof fetch
}

beforeEach(() => {
  storedVersion = 5
  storedDefinition = { nodes: [], edges: [], variables: [] }
  installServer()
  useAppStore.setState({
    selectedWorkflowId: 'wf-1',
    workflows: [{ id: 'wf-1', name: 'Flow', description: '', projectId: 'p1', isActive: false, isValid: true, version: 5, publishedVersion: null, updatedAt: '' }],
    workflowDefinition: { nodes: [{ id: 'mine', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} }], edges: [], variables: [] } as never,
    workflowBaseVersion: 5,
    saveConflict: null,
    isDirty: true,
  })
})
afterEach(() => { globalThis.fetch = realFetch })

describe('saving while someone else also edits', () => {
  test('the update schema accepts a base version', () => {
    expect(UpdateWorkflowSchema.safeParse({ baseVersion: 3 }).success).toBe(true)
    expect(UpdateWorkflowSchema.safeParse({ baseVersion: -1 }).success).toBe(false)
  })
  test('a save sends the version it started from and moves on to the new one', async () => {
    expect(await useAppStore.getState().saveWorkflow()).toBe(true)
    expect(calls[0].body?.baseVersion).toBe(5)
    expect(useAppStore.getState().workflowBaseVersion).toBe(6)
    expect(useAppStore.getState().saveConflict).toBeNull()
  })
  test('a save behind the stored version is refused and keeps the local edits', async () => {
    storedVersion = 7
    expect(await useAppStore.getState().saveWorkflow()).toBe(false)
    const state = useAppStore.getState()
    expect(state.saveConflict).toEqual({ currentVersion: 7 })
    expect(state.isDirty).toBe(true)
    expect(state.workflowDefinition.nodes.map(n => n.id)).toEqual(['mine'])
  })
  test('"save mine over it" saves on top of their version', async () => {
    storedVersion = 7
    await useAppStore.getState().saveWorkflow()
    await useAppStore.getState().resolveSaveConflict('overwrite')
    const puts = calls.filter(call => call.method === 'PUT')
    expect(puts.map(call => call.body?.baseVersion)).toEqual([5, 7])
    expect(useAppStore.getState().saveConflict).toBeNull()
    expect(useAppStore.getState().workflowBaseVersion).toBe(8)
  })
  test('"load their version" replaces the local edits and adopts their version', async () => {
    storedVersion = 7
    storedDefinition = { nodes: [{ id: 'theirs' }], edges: [], variables: [] } as never
    await useAppStore.getState().saveWorkflow()
    await useAppStore.getState().resolveSaveConflict('reload')
    const state = useAppStore.getState()
    expect(state.workflowDefinition.nodes.map(n => n.id)).toEqual(['theirs'])
    expect(state.workflowBaseVersion).toBe(7)
    expect(state.isDirty).toBe(false)
    expect(state.saveConflict).toBeNull()
  })
  test('without a known version the save is not blocked (older clients keep working)', async () => {
    useAppStore.setState({ workflowBaseVersion: null })
    expect(await useAppStore.getState().saveWorkflow()).toBe(true)
    expect(calls[0].body && 'baseVersion' in calls[0].body).toBe(false)
  })
  test('the route refuses a stale base version before writing', () => {
    const route = fs.readFileSync(path.join(process.cwd(), 'src/app/api/v1/workflows/[id]/route.ts'), 'utf8')
    const check = route.indexOf("code: 'VERSION_CONFLICT'")
    expect(check).toBeGreaterThan(0)
    expect(check).toBeLessThan(route.indexOf("rpc('save_workflow_revision'"))
    expect(route).toContain('status: 409')
  })
  test('the canvas shows the conflict dialog', () => {
    const editor = fs.readFileSync(path.join(process.cwd(), 'src/components/canvas/canvas-editor.tsx'), 'utf8')
    expect(editor).toContain('<SaveConflictDialog />')
  })
})
