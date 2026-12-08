import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { runSystemCheck, type CheckApi } from '@/lib/system-check'

type Handler = (path: string, body?: unknown) => { data?: unknown } | Promise<{ data?: unknown }>

function fakeApi(overrides: Partial<Record<string, Handler>> = {}) {
  const calls: string[] = []
  let polls = 0
  const base: Record<string, Handler> = {
    'GET /api/v1/profile': () => ({ data: { org_id: 'org1' } }),
    'GET /api/v1/organizations/org1': () => ({ data: {} }),
    'GET /api/v1/organizations/members': () => ({ data: { data: [] } }),
    'GET /api/v1/projects': () => ({ data: { data: [{ id: 'p1' }] } }),
    'POST /api/v1/projects': () => ({ data: { id: 'pNew' } }),
    'POST /api/v1/workflows': () => ({ data: { id: 'w1' } }),
    'GET /api/v1/workflows/w1': () => ({ data: { name: 'x' } }),
    'PUT /api/v1/workflows/w1': () => ({ data: {} }),
    'POST /api/v1/workflows/w1/execute': () => ({ data: { executionId: 'e1' } }),
    'GET /api/v1/executions/e1': () => ({ data: { status: ++polls > 2 ? 'completed' : 'running' } }),
    'DELETE /api/v1/workflows/w1': () => ({ data: {} }),
    'DELETE /api/v1/projects/pNew': () => ({ data: {} }),
  }
  const table = { ...base, ...overrides }
  const call = (method: string) => async (p: string, body?: unknown) => {
    const key = `${method} ${p.split('?')[0]}`
    calls.push(key)
    const handler = table[key]
    if (!handler) throw new Error(`unexpected ${key}`)
    return handler(p, body)
  }
  const api: CheckApi = { get: call('GET'), post: call('POST') as CheckApi['post'], put: call('PUT'), delete: call('DELETE') }
  return { api, calls }
}

const fast = { sleep: async () => {}, pollMs: 1000, runTimeoutMs: 5000 }

describe('runSystemCheck', () => {
  test('passes when every step works, and deletes the workflow it made', async () => {
    const { api, calls } = fakeApi()
    const result = await runSystemCheck(api, fast)
    expect(result.passed).toBe(true)
    expect(result.steps.map(s => s.status)).toEqual(['ok', 'ok', 'ok', 'ok'])
    expect(calls).toContain('DELETE /api/v1/workflows/w1')
    expect(calls).not.toContain('POST /api/v1/projects')
  })

  test('a failing member list stops at the account step with a plain explanation', async () => {
    const { api } = fakeApi({ 'GET /api/v1/organizations/members': () => { throw new Error('PGRST200') } })
    const result = await runSystemCheck(api, fast)
    expect(result.passed).toBe(false)
    expect(result.steps[0].status).toBe('failed')
    expect(result.steps[0].detail).toBe('PGRST200')
    expect(result.steps[0].help).toContain('profile or team')
    expect(result.steps.slice(1).every(s => s.status === 'pending')).toBe(true)
  })

  test('a worker that never finishes the run fails the last step and still cleans up', async () => {
    const { api, calls } = fakeApi({ 'GET /api/v1/executions/e1': () => ({ data: { status: 'pending' } }) })
    const result = await runSystemCheck(api, fast)
    expect(result.passed).toBe(false)
    expect(result.steps[3].status).toBe('failed')
    expect(result.steps[3].detail).toContain('did not pick the run up')
    expect(result.steps[3].help).toContain('background worker')
    expect(calls).toContain('DELETE /api/v1/workflows/w1')
  })

  test('a run that ends as failed is reported with its status', async () => {
    const { api } = fakeApi({ 'GET /api/v1/executions/e1': () => ({ data: { status: 'failed' } }) })
    const result = await runSystemCheck(api, fast)
    expect(result.steps[3].detail).toBe('The run ended as "failed"')
  })

  test('creates, and then removes, a project when the account has none', async () => {
    const { api, calls } = fakeApi({ 'GET /api/v1/projects': () => ({ data: { data: [] } }) })
    const result = await runSystemCheck(api, fast)
    expect(result.passed).toBe(true)
    expect(calls).toContain('POST /api/v1/projects')
    expect(calls).toContain('DELETE /api/v1/projects/pNew')
  })

  test('never deletes a project it did not create', async () => {
    const { api, calls } = fakeApi()
    await runSystemCheck(api, fast)
    expect(calls.some(c => c.startsWith('DELETE /api/v1/projects'))).toBe(false)
  })
})

describe('settings page shows the system check', () => {
  test('the profile page renders the card', () => {
    const page = fs.readFileSync(path.join(process.cwd(), 'src/components/settings/profile-page.tsx'), 'utf8')
    expect(page).toContain('<SystemCheckCard />')
  })
})
