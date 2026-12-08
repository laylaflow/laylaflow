/**
 * In-app system check: proves the signed-in user can load their data and that a real workflow runs
 * through the background worker. It creates one harmless workflow (a trigger and a small
 * calculation, nothing is sent anywhere), runs it, waits for the result, and deletes it.
 *
 * The API client is passed in so the logic is testable without a browser or a server.
 */

export interface CheckApi {
  get: (path: string) => Promise<{ data?: unknown }>
  post: (path: string, body?: unknown, options?: { headers?: Record<string, string> }) => Promise<{ data?: unknown }>
  put: (path: string, body?: unknown) => Promise<{ data?: unknown }>
  delete: (path: string, body?: unknown) => Promise<{ data?: unknown }>
}

export type CheckStatus = 'pending' | 'running' | 'ok' | 'failed'

export interface CheckStep {
  id: string
  label: string
  status: CheckStatus
  /** Plain-language explanation, shown when the step fails. */
  help?: string
  detail?: string
}

export const SYSTEM_CHECK_STEPS: ReadonlyArray<{ id: string; label: string; help: string }> = [
  { id: 'account', label: 'Your account, team and organization load', help: 'The app could not load your profile or team. Sign out and back in; if it repeats, the database connection needs attention.' },
  { id: 'project', label: 'A project is available', help: 'Projects could not be read or created. This usually means a database permission problem.' },
  { id: 'save', label: 'A workflow can be saved and switched on', help: 'The workflow could not be saved. Check your plan limits or the database connection.' },
  { id: 'run', label: 'The background worker runs it to the end', help: 'The workflow was accepted but never finished. The background worker may be stopped or unable to reach its queue (Redis).' },
]

const TERMINAL = new Set(['completed', 'failed', 'timeout', 'cancelled'])

function reasonOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message.slice(0, 200)
  return 'Unknown problem'
}

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

export interface RunOptions {
  /** How long to wait for the worker to finish the run. */
  runTimeoutMs?: number
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  onStep?: (steps: CheckStep[]) => void
}

export async function runSystemCheck(api: CheckApi, options: RunOptions = {}): Promise<{ passed: boolean; steps: CheckStep[] }> {
  const runTimeoutMs = options.runTimeoutMs ?? 45_000
  const pollMs = options.pollMs ?? 1_000
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
  const steps: CheckStep[] = SYSTEM_CHECK_STEPS.map(step => ({ id: step.id, label: step.label, status: 'pending' as CheckStatus }))
  const publish = () => options.onStep?.(steps.map(step => ({ ...step })))
  const find = (id: string) => steps.find(step => step.id === id)!
  const helpFor = (id: string) => SYSTEM_CHECK_STEPS.find(step => step.id === id)!.help

  let createdProjectId: string | null = null
  let workflowId: string | null = null

  async function step<T>(id: string, run: () => Promise<T>): Promise<T> {
    find(id).status = 'running'
    publish()
    try {
      const result = await run()
      find(id).status = 'ok'
      publish()
      return result
    } catch (error) {
      const failed = find(id)
      failed.status = 'failed'
      failed.help = helpFor(id)
      failed.detail = reasonOf(error)
      publish()
      throw error
    }
  }

  publish()
  try {
    await step('account', async () => {
      const profile = obj((await api.get('/api/v1/profile')).data)
      const orgId = typeof profile.org_id === 'string' ? profile.org_id : ''
      if (!orgId) throw new Error('Your profile has no organization')
      await api.get(`/api/v1/organizations/${encodeURIComponent(orgId)}`)
      await api.get('/api/v1/organizations/members?pageSize=100')
    })

    const projectId = await step('project', async () => {
      const list = obj((await api.get('/api/v1/projects?pageSize=100')).data)
      const first = Array.isArray(list.data) ? obj(list.data[0]) : {}
      if (typeof first.id === 'string') return first.id
      const created = obj((await api.post('/api/v1/projects', { name: `System check ${Date.now()}`, description: 'Temporary system check' })).data)
      if (typeof created.id !== 'string') throw new Error('The project was not created')
      createdProjectId = created.id
      return created.id
    })

    await step('save', async () => {
      const created = obj((await api.post('/api/v1/workflows', { projectId, name: `System check ${Date.now()}`, description: 'Temporary system check' })).data)
      if (typeof created.id !== 'string') throw new Error('The workflow was not created')
      workflowId = created.id
      const current = obj((await api.get(`/api/v1/workflows/${encodeURIComponent(workflowId)}`)).data)
      await api.put(`/api/v1/workflows/${encodeURIComponent(workflowId)}`, {
        name: typeof current.name === 'string' ? current.name : 'System check',
        isActive: true,
        definition: {
          nodes: [
            { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
            { id: 'sum', type: 'formula', position: { x: 300, y: 0 }, data: { expression: '2 + 3' } },
          ],
          edges: [{ id: 'trigger-sum', source: 'trigger', target: 'sum' }],
          variables: [],
        },
      })
    })

    await step('run', async () => {
      const started = obj((await api.post(`/api/v1/workflows/${encodeURIComponent(workflowId!)}/execute`,
        { triggerType: 'api', triggerData: {} },
        { headers: { 'Idempotency-Key': `system-check-${Date.now()}` } })).data)
      const executionId = typeof started.executionId === 'string' ? started.executionId : ''
      if (!executionId) throw new Error('The run was not created')
      let status = 'pending'
      let waited = 0
      while (!TERMINAL.has(status) && waited <= runTimeoutMs) {
        await sleep(pollMs)
        waited += pollMs
        const detail = obj((await api.get(`/api/v1/executions/${encodeURIComponent(executionId)}`)).data)
        if (typeof detail.status === 'string') status = detail.status
      }
      if (status !== 'completed') {
        throw new Error(TERMINAL.has(status) ? `The run ended as "${status}"` : 'The worker did not pick the run up in time')
      }
    })
  } catch {
    // The failing step already recorded its reason.
  } finally {
    // Always remove what the check created, whatever happened.
    if (workflowId) await api.delete(`/api/v1/workflows/${encodeURIComponent(workflowId)}`).catch(() => {})
    if (createdProjectId) await api.delete(`/api/v1/projects/${encodeURIComponent(createdProjectId)}`).catch(() => {})
  }

  return { passed: steps.every(step => step.status === 'ok'), steps: steps.map(step => ({ ...step })) }
}
