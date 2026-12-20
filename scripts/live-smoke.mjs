#!/usr/bin/env node
/**
 * Live smoke test: proves a signed-in user can run a workflow on a deployed site.
 *
 *   LIVE_BASE_URL=https://laylaflow.onrender.com \
 *   LIVE_EMAIL=you@example.com LIVE_PASSWORD='...' node scripts/live-smoke.mjs
 *
 * It signs in, creates one harmless workflow (a trigger and a small calculation, nothing is sent
 * anywhere), runs it, waits for the worker to finish it, and deletes it. Credentials come only
 * from the environment and are never printed.
 */

const baseUrl = (process.env.LIVE_BASE_URL || '').replace(/\/$/, '')
const email = process.env.LIVE_EMAIL
const password = process.env.LIVE_PASSWORD
if (!baseUrl || !email || !password) {
  console.error('Set LIVE_BASE_URL, LIVE_EMAIL and LIVE_PASSWORD.')
  process.exit(2)
}

const TERMINAL = new Set(['completed', 'failed', 'timeout', 'cancelled'])
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
let token = null
let workflowId = null
let createdProjectId = null

async function call(path, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = await response.json().catch(() => null)
  if (!response.ok) {
    const reason = json?.error || json?.message || 'no detail'
    throw new Error(`${method} ${path} answered ${response.status} (${typeof reason === 'string' ? reason : 'see server logs'})`)
  }
  return json
}

const steps = []
async function step(name, run) {
  const started = Date.now()
  try {
    const result = await run()
    steps.push({ name, ok: true, ms: Date.now() - started })
    console.log(`ok    ${name} (${Date.now() - started} ms)`)
    return result
  } catch (error) {
    steps.push({ name, ok: false, ms: Date.now() - started })
    console.log(`FAIL  ${name}: ${error instanceof Error ? error.message : String(error)}`)
    throw error
  }
}

async function cleanup() {
  if (workflowId) await call(`/api/v1/workflows/${workflowId}`, { method: 'DELETE' }).catch(() => {})
  if (createdProjectId) await call(`/api/v1/projects/${createdProjectId}`, { method: 'DELETE' }).catch(() => {})
}

try {
  await step('site is up', async () => {
    const live = await fetch(`${baseUrl}/api/v1/live`)
    if (!live.ok) throw new Error(`liveness answered ${live.status}`)
  })

  await step('database, Redis and execution worker are healthy', async () => {
    const response = await fetch(`${baseUrl}/api/v1/health`, { signal: AbortSignal.timeout(15000) })
    const health = await response.json().catch(() => null)
    if (!response.ok || health?.status !== 'healthy') {
      const checks = health?.checks && typeof health.checks === 'object'
        ? Object.entries(health.checks).filter(([, check]) => check?.status !== 'ok').map(([name]) => name)
        : []
      throw new Error(`health answered ${response.status} with status ${String(health?.status || 'unknown')}${checks.length ? `; failing checks: ${checks.join(', ')}` : ''}`)
    }
    for (const name of ['env', 'database', 'redis', 'worker']) {
      if (health.checks?.[name]?.status !== 'ok') throw new Error(`health check ${name} is not ok`)
    }
  })

  await step('sign in', async () => {
    const result = await call('/api/auth', { method: 'POST', body: { email, password } })
    token = result?.data?.session?.access_token || null
    if (!token) throw new Error('no access token came back (is multi-factor sign-in on for this account?)')
  })

  await step('load profile, organization and members (what the login screen needs)', async () => {
    const profile = await call('/api/v1/profile')
    const orgId = profile?.data?.org_id
    if (!orgId) throw new Error('profile has no organization')
    await call(`/api/v1/organizations/${orgId}`)
    await call('/api/v1/organizations/members?pageSize=100')
  })

  const project = await step('find or create a project', async () => {
    const projects = await call('/api/v1/projects?pageSize=100')
    const existing = projects?.data?.data?.[0]
    if (existing?.id) return existing
    const created = await call('/api/v1/projects', { method: 'POST', body: { name: `Smoke ${Date.now()}`, description: 'Temporary live smoke test' } })
    createdProjectId = created?.data?.id || null
    if (!createdProjectId) throw new Error('project was not created')
    return created.data
  })

  await step('create and activate a harmless workflow', async () => {
    const created = await call('/api/v1/workflows', { method: 'POST', body: { projectId: project.id, name: `Smoke ${Date.now()}`, description: 'Temporary live smoke test' } })
    workflowId = created?.data?.id
    if (!workflowId) throw new Error('workflow was not created')
    const current = await call(`/api/v1/workflows/${workflowId}`)
    await call(`/api/v1/workflows/${workflowId}`, {
      method: 'PUT',
      body: {
        name: current.data.name,
        isActive: true,
        definition: {
          nodes: [
            { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
            { id: 'sum', type: 'formula', position: { x: 300, y: 0 }, data: { expression: '2 + 3' } },
          ],
          edges: [{ id: 'trigger-sum', source: 'trigger', target: 'sum' }],
          variables: [],
        },
      },
    })
  })

  await step('worker runs it to completion', async () => {
    const started = await call(`/api/v1/workflows/${workflowId}/execute`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `live-smoke-${Date.now()}` },
      body: { triggerType: 'api', triggerData: {} },
    })
    const executionId = started?.data?.executionId
    if (!executionId) throw new Error('no execution was created')
    let status = 'pending'
    for (let i = 0; i < 60 && !TERMINAL.has(status); i += 1) {
      await wait(1000)
      status = (await call(`/api/v1/executions/${executionId}`))?.data?.status || status
    }
    if (status !== 'completed') throw new Error(`execution ended as "${status}"${TERMINAL.has(status) ? '' : ' (the worker did not pick it up in 60 s)'}`)
  })

  console.log('\nPASS: sign-in, data load and a real workflow run all work on this site.')
} catch {
  console.log(`\nFAIL after ${steps.filter(s => s.ok).length} passing step(s).`)
  process.exitCode = 1
} finally {
  await cleanup()
}
