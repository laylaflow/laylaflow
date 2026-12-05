import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { useAppStore } from '@/lib/store'

// These tests drive the real store with a stubbed `fetch`, so they cover the
// save -> validity -> run/activate path the canvas header depends on without
// mocking any module (module mocks are process-global in Bun).

type Call = { url: string; method: string; body: unknown }

const originalFetch = globalThis.fetch
let calls: Call[] = []

function stubFetch(handler: (call: Call) => { status?: number; json: unknown }) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }
    calls.push(call)
    const { status = 200, json } = handler(call)
    return new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
}

const baseWorkflow = {
  id: 'wf-1',
  name: 'Demo',
  description: '',
  projectId: 'p-1',
  isActive: false,
  isValid: true,
  version: 1,
  publishedVersion: null,
  updatedAt: '2026-11-05T00:00:00Z',
}

beforeEach(() => {
  calls = []
  useAppStore.setState({
    workflows: [{ ...baseWorkflow }],
    selectedWorkflowId: 'wf-1',
    isDirty: true,
    isSaving: false,
    executions: [],
  })
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('workflow save, activate and run feedback', () => {
  it('creates and selects a persisted workflow before the canvas can save or run it', async () => {
    stubFetch(() => ({
      status: 201,
      json: {
        success: true,
        data: { id: 'wf-new', name: 'New automation', description: '', project_id: 'p-1', is_active: false, is_valid: false, version: 1 },
      },
    }))
    const created = await useAppStore.getState().createWorkflow('p-1', 'New automation')
    expect(created?.id).toBe('wf-new')
    expect(useAppStore.getState().selectedWorkflowId).toBe('wf-new')
    expect(useAppStore.getState().workflowDefinition).toEqual({ nodes: [], edges: [], variables: [] })
    expect(useAppStore.getState().isDirty).toBe(false)
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: '/api/v1/workflows',
      body: { projectId: 'p-1', name: 'New automation', description: '' },
    })
  })

  it('mirrors the server validity verdict into the workflow list after a save', async () => {
    stubFetch(() => ({
      json: {
        success: true,
        data: { id: 'wf-1', name: 'Demo', project_id: 'p-1', is_active: false, is_valid: false, version: 2, validation_errors: ['Node x is unreachable'] },
      },
    }))
    const saved = await useAppStore.getState().saveWorkflow()
    expect(saved).toBe(true)
    const workflow = useAppStore.getState().workflows[0]
    expect(workflow.isValid).toBe(false)
    expect(workflow.version).toBe(2)
    expect(useAppStore.getState().isDirty).toBe(false)
  })

  it('keeps the workflow dirty and returns false when a save fails', async () => {
    stubFetch(() => ({ status: 500, json: { success: false, error: 'Failed to update workflow' } }))
    const saved = await useAppStore.getState().saveWorkflow()
    expect(saved).toBe(false)
    expect(useAppStore.getState().isDirty).toBe(true)
    expect(useAppStore.getState().isSaving).toBe(false)
  })

  it('activates a workflow and updates the list', async () => {
    stubFetch(() => ({
      json: { success: true, data: { id: 'wf-1', name: 'Demo', project_id: 'p-1', is_active: true, is_valid: true, version: 1 } },
    }))
    const ok = await useAppStore.getState().updateWorkflow('wf-1', { isActive: true })
    expect(ok).toBe(true)
    expect(useAppStore.getState().workflows[0].isActive).toBe(true)
    expect(calls[0]).toMatchObject({ method: 'PUT', url: '/api/v1/workflows/wf-1', body: { isActive: true } })
  })

  it('reports failure without changing the list when activation is rejected', async () => {
    stubFetch(() => ({ status: 400, json: { success: false, error: 'Cannot activate an invalid workflow' } }))
    const ok = await useAppStore.getState().updateWorkflow('wf-1', { isActive: true })
    expect(ok).toBe(false)
    expect(useAppStore.getState().workflows[0].isActive).toBe(false)
  })

  it('returns false and adds no execution when the server refuses to run an inactive workflow', async () => {
    stubFetch(() => ({ status: 500, json: { success: false, error: 'Workflow is inactive and cannot be executed' } }))
    const started = await useAppStore.getState().runWorkflow('wf-1')
    expect(started).toBe(false)
    expect(useAppStore.getState().executions).toHaveLength(0)
  })

  it('records a pending execution when a run starts', async () => {
    stubFetch(() => ({ status: 201, json: { success: true, data: { executionId: 'ex-1' } } }))
    const started = await useAppStore.getState().runWorkflow('wf-1')
    expect(started).toBe(true)
    expect(useAppStore.getState().executions[0]).toMatchObject({ id: 'ex-1', workflowId: 'wf-1', status: 'pending' })
    expect(calls[0].body).toMatchObject({ triggerType: 'manual' })
  })
})

describe('session restore', () => {
  const profile = { id: 'u-1', email: 'a@example.com', display_name: 'A', role: 'owner', org_id: 'org-1' }
  const restoreFetch = () => stubFetch(({ url }) => {
    if (url === '/api/auth') return { json: { success: true, data: { session: { access_token: 'tok' } } } }
    if (url === '/api/v1/profile') return { json: { success: true, data: profile } }
    if (url.startsWith('/api/v1/organizations/members')) return { json: { success: true, data: { data: [] } } }
    if (url.startsWith('/api/v1/organizations/')) return { json: { success: true, data: { id: 'org-1', name: 'Org' } } }
    if (url.startsWith('/api/v1/projects')) return { json: { success: true, data: { data: [] } } }
    return { json: { success: true, data: { data: [] } } }
  })

  it('leaves the login page when a session is restored, so a reload does not show the login form again', async () => {
    restoreFetch()
    useAppStore.setState({ isInitialized: false, isAuthenticated: false, currentPage: 'login' })
    await useAppStore.getState().restoreSession()
    expect(useAppStore.getState().isAuthenticated).toBe(true)
    expect(useAppStore.getState().currentPage).toBe('dashboard')
  })

  it('does not move a user who is already on another page', async () => {
    restoreFetch()
    useAppStore.setState({ isInitialized: false, isAuthenticated: false, currentPage: 'canvas' })
    await useAppStore.getState().restoreSession()
    expect(useAppStore.getState().currentPage).toBe('canvas')
  })
})
