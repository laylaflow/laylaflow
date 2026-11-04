const baseUrl = process.env.E2E_BASE_URL || process.env.NEXT_PUBLIC_APP_URL
const email = process.env.E2E_EMAIL
const password = process.env.E2E_PASSWORD
if (!baseUrl || !email || !password) { console.error('E2E smoke requires E2E_BASE_URL, E2E_EMAIL and E2E_PASSWORD'); process.exit(2) }
const root = baseUrl.replace(/\/$/, '')
let accessToken = null
let createdProjectId = null
let workflowId = null

async function request(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) }
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  const response = await fetch(`${root}${path}`, { ...options, headers })
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(`${options.method || 'GET'} ${path} -> ${response.status}: ${JSON.stringify(body)}`)
  return body
}

try {
  const login = await request('/api/auth', { method: 'POST', body: JSON.stringify({ email, password }) })
  accessToken = login?.data?.session?.access_token
  if (!accessToken) throw new Error('Login succeeded without an access token')

  const projects = await request('/api/v1/projects?pageSize=100')
  let project = projects?.data?.data?.[0]
  if (!project) {
    const createdProject = await request('/api/v1/projects', { method: 'POST', body: JSON.stringify({ name: `E2E Project ${Date.now()}`, description: 'Temporary production E2E project' }) })
    project = createdProject?.data
    createdProjectId = project?.id || null
  }
  if (!project?.id) throw new Error('E2E account could not obtain a project')

  const workflow = await request('/api/v1/workflows', { method: 'POST', body: JSON.stringify({ projectId: project.id, name: `E2E Smoke ${Date.now()}`, description: 'Automated production smoke workflow' }) })
  workflowId = workflow?.data?.id
  if (!workflowId) throw new Error('Workflow creation did not return an id')

  const fetched = await request(`/api/v1/workflows/${workflowId}`)
  if (fetched?.data?.id !== workflowId) throw new Error('Workflow read-after-write failed')

  const validDefinition = {
    nodes: [{ id: 'trigger', type: 'trigger', position: { x: 0, y: 0 }, data: {} }],
    edges: [],
    variables: [],
  }
  await request(`/api/v1/workflows/${workflowId}`, { method: 'PUT', body: JSON.stringify({ name: fetched.data.name, definition: validDefinition, isActive: true }) })
  await request(`/api/v1/workflows/${workflowId}/versions`)

  const execution = await request(`/api/v1/workflows/${workflowId}/execute`, { method: 'POST', body: JSON.stringify({ triggerType: 'api', triggerData: { smoke: true } }) })
  const executionId = execution?.data?.executionId
  if (!executionId) throw new Error('Execution did not return an id')

  let finalStatus = null
  for (let i = 0; i < 30; i += 1) {
    const detail = await request(`/api/v1/executions/${executionId}`)
    finalStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(finalStatus)) break
    await new Promise(r => setTimeout(r, 1000))
  }
  if (finalStatus !== 'completed') throw new Error(`Production E2E execution did not complete successfully: ${finalStatus}`)

  console.log('Production E2E smoke passed.')
} finally {
  if (workflowId && accessToken) {
    await request(`/api/v1/workflows/${workflowId}`, { method: 'DELETE' }).catch(() => {})
  }
  if (createdProjectId && accessToken) {
    await request(`/api/v1/projects/${createdProjectId}`, { method: 'DELETE' }).catch(() => {})
  }
}
