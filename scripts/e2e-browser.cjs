const { chromium } = require('playwright')

const baseUrl = process.env.E2E_BASE_URL
const primaryEmail = process.env.E2E_EMAIL
const primaryPassword = process.env.E2E_PASSWORD
const secondaryEmail = process.env.E2E_SECOND_EMAIL
const secondaryPassword = process.env.E2E_SECOND_PASSWORD

if (!baseUrl || !primaryEmail || !primaryPassword || !secondaryEmail || !secondaryPassword) {
  throw new Error('Browser E2E requires E2E_BASE_URL and both staging user credentials')
}

async function waitForCount(locator, expected, timeoutMs, description) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await locator.count() === expected) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out waiting for ${description}`)
}

async function signIn(page, email, password) {
  // The product shell lives at /app; the root is the public marketing page.
  await page.goto(new URL('/app', baseUrl).toString(), { waitUntil: 'domcontentloaded' })
  await page.locator('#email').waitFor({ state: 'visible', timeout: 30000 })
  await page.locator('#email').fill(email)
  await page.locator('#password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('button', { name: 'Canvas', exact: true }).waitFor({ state: 'visible', timeout: 30000 })
}

// Accounts start with no project and the Canvas needs one, so the owner creates
// the shared workspace (the member sees it through the organization).
async function ensureProject(page) {
  await page.evaluate(async () => {
    const list = await (await fetch('/api/v1/projects?pageSize=100', { credentials: 'include' })).json()
    if ((list.data?.data || list.data || []).length) return
    const response = await fetch('/api/v1/projects', {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: `Browser E2E ${Date.now()}`, description: 'Temporary browser E2E project' }),
    })
    if (!response.ok) throw new Error(`Could not create the browser E2E project: ${response.status}`)
  })
}

async function openCanvas(page) {
  await page.goto(new URL('/app', baseUrl).toString(), { waitUntil: 'domcontentloaded' })
  const canvasNav = page.getByRole('button', { name: 'Canvas', exact: true })
  await canvasNav.waitFor({ state: 'visible', timeout: 30000 })
  await canvasNav.click()
  await page.locator('.react-flow').first().waitFor({ state: 'visible', timeout: 30000 })
}

async function verifyAiOperationsWorkspace(page) {
  await page.goto(new URL('/app', baseUrl).toString(), { waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor({ state: 'visible', timeout: 30000 })
  const navigation = page.getByRole('button', { name: 'AI Operations', exact: true }).first()
  await navigation.waitFor({ state: 'visible', timeout: 20000 })
  await navigation.click()
  await page.getByRole('heading', { name: 'AI Operations', exact: true }).waitFor({ state: 'visible', timeout: 20000 })
  await page.getByText('Incident and repair queue', { exact: true }).waitFor({ state: 'visible', timeout: 15000 })
  await page.getByRole('button', { name: 'Refresh', exact: true }).waitFor({ state: 'visible', timeout: 10000 })
  if (await page.getByRole('alert').count()) {
    const message = await page.getByRole('alert').first().innerText()
    throw new Error(`AI Operations workspace could not load its authenticated incident feed: ${message}`)
  }
}

async function verifyCanvasEditing(page) {
  await page.goto(new URL('/app', baseUrl).toString(), { waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor({ state: 'visible', timeout: 30000 })

  const workflowName = `Canvas Browser E2E ${Date.now()}`
  page.once('dialog', dialog => dialog.accept(workflowName))
  await page.getByRole('button', { name: 'New Workflow', exact: true }).click()
  await page.getByRole('button', { name: /Manual Trigger/ }).waitFor({ state: 'visible', timeout: 30000 })
  await page.getByRole('button', { name: /Manual Trigger/ }).click()
  await page.getByRole('button', { name: /If \/ Else/ }).click()
  const nodes = page.locator('.react-flow__node')
  await waitForCount(nodes, 2, 10000, 'two canvas nodes after palette insertion')

  // Exercise the actual editor history and clipboard controls, not just the
  // pure helper functions. Copy/paste must add a new node; undo/redo must
  // restore the previous graph without losing its node data.
  await nodes.first().click()
  await nodes.nth(1).click({ modifiers: ['Control'] })
  await page.getByRole('button', { name: 'Copy', exact: true }).click()
  await page.getByRole('button', { name: 'Paste', exact: true }).click()
  await waitForCount(nodes, 4, 10000, 'pasted multi-selection')
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await waitForCount(nodes, 2, 10000, 'canvas undo')
  await page.getByRole('button', { name: 'Redo', exact: true }).click()
  await waitForCount(nodes, 4, 10000, 'canvas redo')
  await page.getByRole('button', { name: 'Auto-layout', exact: true }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByText('Saved!', { exact: true }).waitFor({ state: 'visible', timeout: 15000 })

  // Reload the app, reopen the saved workflow from the dashboard and verify
  // that the edited graph is restored from the backend.
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor({ state: 'visible', timeout: 30000 })
  const workflowRow = page.getByText(workflowName, { exact: true })
  await workflowRow.waitFor({ state: 'visible', timeout: 20000 })
  await workflowRow.click()
  await waitForCount(page.locator('.react-flow__node'), 4, 15000, 'saved canvas graph after reload')

  // Replace the draft graph with one trigger and two independent pure formula
  // nodes. Running from the real Canvas Run button must create one parallel
  // wave, persist both results, and expose the wave in Execution History.
  const workflowId = await page.evaluate(async (name) => {
    const response = await fetch(`/api/v1/workflows?search=${encodeURIComponent(name)}&limit=50`, { credentials: 'include' })
    const payload = await response.json()
    if (!response.ok || !payload.success) throw new Error(payload.error || 'Could not load the saved workflow')
    const rows = payload.data?.data || []
    const workflow = rows.find(row => row.name === name)
    if (!workflow?.id) throw new Error('Saved workflow was not found in the authenticated workflow list')
    const definition = {
      nodes: [
        { id: 'manual-start', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
        { id: 'formula-a', type: 'formula', position: { x: 280, y: -100 }, data: { label: 'Formula A', expression: '1 + 1' } },
        { id: 'formula-b', type: 'formula', position: { x: 280, y: 100 }, data: { label: 'Formula B', expression: '2 + 2' } },
      ],
      edges: [
        { id: 'edge-start-a', source: 'manual-start', target: 'formula-a' },
        { id: 'edge-start-b', source: 'manual-start', target: 'formula-b' },
      ],
      variables: [],
    }
    const saved = await fetch(`/api/v1/workflows/${encodeURIComponent(workflow.id)}`, {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ definition }),
    })
    const savedPayload = await saved.json()
    if (!saved.ok || !savedPayload.success) throw new Error(savedPayload.error || 'Could not save the parallel test workflow')
    return workflow.id
  }, workflowName)

  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor({ state: 'visible', timeout: 30000 })
  await page.getByText(workflowName, { exact: true }).click()
  await page.getByRole('button', { name: 'Run', exact: true }).click()
  await page.getByText('Run started', { exact: true }).waitFor({ state: 'visible', timeout: 15000 })

  let executionId = null
  let executionLogs = null
  const runDeadline = Date.now() + 45000
  while (Date.now() < runDeadline) {
    const observed = await page.evaluate(async (id) => {
      const response = await fetch(`/api/v1/executions?workflowId=${encodeURIComponent(id)}&page=1&pageSize=20`, { credentials: 'include' })
      const payload = await response.json()
      if (!response.ok || !payload.success) throw new Error(payload.error || 'Could not inspect workflow executions')
      const execution = (payload.data?.data || [])[0]
      if (!execution) return null
      if (execution.status !== 'completed' && execution.status !== 'failed' && execution.status !== 'timeout') return { id: execution.id, status: execution.status }
      const logsResponse = await fetch(`/api/v1/executions/${encodeURIComponent(execution.id)}/logs?limit=20&offset=0`, { credentials: 'include' })
      const logsPayload = await logsResponse.json()
      if (!logsResponse.ok || !logsPayload.success) throw new Error(logsPayload.error || 'Could not inspect node execution logs')
      return { id: execution.id, status: execution.status, nodes: logsPayload.data?.data || [] }
    }, workflowId)
    if (observed) {
      executionId = observed.id
      if (observed.status === 'failed' || observed.status === 'timeout') throw new Error(`Parallel workflow ended ${observed.status}: ${JSON.stringify(observed.nodes || [])}`)
      if (observed.status === 'completed') {
        executionLogs = observed.nodes
        break
      }
    }
    await page.waitForTimeout(500)
  }
  if (!executionId || !executionLogs) throw new Error('Parallel workflow did not complete within 45 seconds')
  const formulaA = executionLogs.find(node => node.node_id === 'formula-a')
  const formulaB = executionLogs.find(node => node.node_id === 'formula-b')
  if (!formulaA || !formulaB || formulaA.status !== 'success' || formulaB.status !== 'success') {
    throw new Error('Both parallel formula nodes must persist successful checkpoints')
  }
  if (formulaA.output?.result !== 2 || formulaB.output?.result !== 4) {
    throw new Error('Parallel fan-in must preserve each namespaced formula result')
  }
  const aStart = Date.parse(formulaA.started_at)
  const bStart = Date.parse(formulaB.started_at)
  const aEnd = Date.parse(formulaA.finished_at)
  const bEnd = Date.parse(formulaB.finished_at)
  if (!(aStart <= bEnd && bStart <= aEnd)) throw new Error('Formula sibling checkpoints did not overlap in time')

  await page.getByRole('button', { name: 'Executions', exact: true }).click()
  await page.getByRole('heading', { name: 'Execution History', exact: true }).waitFor({ state: 'visible', timeout: 15000 })
  await page.getByRole('button', { name: 'View', exact: true }).first().click()
  await page.getByTestId('parallel-execution-summary').waitFor({ state: 'visible', timeout: 20000 })

  // Exercise the real cancellation control against a durable waiting node.
  await page.evaluate(async (id) => {
    const definition = {
      nodes: [
        { id: 'manual-start', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
        { id: 'delay-wait', type: 'delay', position: { x: 280, y: 0 }, data: { label: 'Wait before continuing', seconds: 120 } },
      ],
      edges: [{ id: 'edge-start-delay', source: 'manual-start', target: 'delay-wait' }],
      variables: [],
    }
    const response = await fetch(`/api/v1/workflows/${encodeURIComponent(id)}`, {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ definition }),
    })
    const payload = await response.json()
    if (!response.ok || !payload.success) throw new Error(payload.error || 'Could not save the cancellation test workflow')
  }, workflowId)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor({ state: 'visible', timeout: 30000 })
  await page.getByText(workflowName, { exact: true }).click()
  await page.getByRole('button', { name: 'Run', exact: true }).click()
  await page.getByText('Run started', { exact: true }).waitFor({ state: 'visible', timeout: 15000 })
  await page.getByRole('button', { name: 'Executions', exact: true }).click()
  await page.getByRole('heading', { name: 'Execution History', exact: true }).waitFor({ state: 'visible', timeout: 15000 })
  await page.getByRole('button', { name: 'View', exact: true }).first().click()
  await page.getByRole('button', { name: 'Cancel run', exact: true }).waitFor({ state: 'visible', timeout: 15000 })
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Cancel run', exact: true }).click()
  await page.getByRole('button', { name: 'Reconcile descendants', exact: true }).waitFor({ state: 'visible', timeout: 15000 })

  const cancelled = await page.evaluate(async (id) => {
    const response = await fetch(`/api/v1/executions?workflowId=${encodeURIComponent(id)}&page=1&pageSize=20`, { credentials: 'include' })
    const payload = await response.json()
    if (!response.ok || !payload.success) throw new Error(payload.error || 'Could not inspect cancelled execution')
    const execution = (payload.data?.data || [])[0]
    if (!execution || execution.status !== 'cancelled') return { status: execution?.status || 'missing' }
    const logsResponse = await fetch(`/api/v1/executions/${encodeURIComponent(execution.id)}/logs?limit=20&offset=0`, { credentials: 'include' })
    const logsPayload = await logsResponse.json()
    if (!logsResponse.ok || !logsPayload.success) throw new Error(logsPayload.error || 'Could not inspect cancelled node history')
    return { status: execution.status, nodes: logsPayload.data?.data || [] }
  }, workflowId)
  if (cancelled.status !== 'cancelled') throw new Error(`Execution cancellation UI did not persist a cancelled run: ${cancelled.status}`)
  const cancelledDelay = cancelled.nodes.find(node => node.node_id === 'delay-wait')
  if (!cancelledDelay || cancelledDelay.status !== 'error' || cancelledDelay.error?.code !== 'EXECUTION_CANCELLED') {
    throw new Error('Cancellation must close the waiting node checkpoint as not started')
  }
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
  const contextA = await browser.newContext()
  const contextB = await browser.newContext()
  const pageA = await contextA.newPage()
  const pageB = await contextB.newPage()
  const pageErrors = []
  pageA.on('pageerror', error => pageErrors.push(`primary: ${error.message}`))
  pageB.on('pageerror', error => pageErrors.push(`secondary: ${error.message}`))

  try {
    await Promise.all([
      signIn(pageA, primaryEmail, primaryPassword),
      signIn(pageB, secondaryEmail, secondaryPassword),
    ])
    await ensureProject(pageA)
    await Promise.all([openCanvas(pageA), openCanvas(pageB)])

    await verifyCanvasEditing(pageA)
    await verifyAiOperationsWorkspace(pageA)
    if (pageErrors.length) throw new Error(`Browser runtime errors: ${pageErrors.join('; ')}`)
    console.log('Browser E2E passed: two authenticated users signed in; the owner edited, copied, pasted, undid, redid, auto-laid out, saved and reloaded a workflow canvas; AI Operations loaded its authenticated incident queue.')
  } catch (error) {
    // Evidence for CI: what the page actually showed when the step failed.
    for (const [label, page] of [['primary', pageA], ['secondary', pageB]]) {
      try {
        const text = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 1200))
        console.error(`[${label}] url=${page.url()} reactFlowNodes=${await page.locator('.react-flow').count()} pageErrors=${JSON.stringify(pageErrors)}\n[${label}] text: ${text}`)
      } catch { /* page may be closed */ }
    }
    throw error
  } finally {
    await Promise.all([contextA.close(), contextB.close()])
    await browser.close()
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
