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

async function signInAndOpenOffice(page, email, password) {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' })
  await page.locator('#email').waitFor({ state: 'visible', timeout: 30000 })
  await page.locator('#email').fill(email)
  await page.locator('#password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  const officeNav = page.getByRole('button', { name: 'Virtual Office' })
  await officeNav.waitFor({ state: 'visible', timeout: 30000 })
  await officeNav.click()
  await page.getByRole('heading', { name: 'Virtual Office', exact: true }).waitFor({ state: 'visible', timeout: 30000 })
  await page.getByTestId('virtual-office-grid').waitFor({ state: 'visible', timeout: 30000 })
  await page.getByTestId('office-connection-status').getByText(/connected/).waitFor({ state: 'visible', timeout: 20000 })
}

async function verifyAiOperationsWorkspace(page) {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' })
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
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' })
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
      signInAndOpenOffice(pageA, primaryEmail, primaryPassword),
      signInAndOpenOffice(pageB, secondaryEmail, secondaryPassword),
    ])
    await pageA.getByText('2 connected', { exact: true }).waitFor({ state: 'visible', timeout: 20000 })
    await pageB.getByText('2 connected', { exact: true }).waitFor({ state: 'visible', timeout: 20000 })

    await pageB.getByRole('button', { name: 'Set Busy', exact: true }).click()
    await waitForCount(pageA.getByTestId('office-member-status').filter({ hasText: /· busy$/ }), 1, 15000, 'second member busy presence in the first browser')
    await pageB.getByRole('button', { name: 'Set Online', exact: true }).click()
    await waitForCount(pageA.getByTestId('office-member-status').filter({ hasText: /· online$/ }), 2, 15000, 'both members online presence in the first browser')

    await verifyCanvasEditing(pageA)
    await verifyAiOperationsWorkspace(pageA)
    if (pageErrors.length) throw new Error(`Browser runtime errors: ${pageErrors.join('; ')}`)
    console.log('Browser E2E passed: two authenticated users observed live Virtual Office presence; the owner edited, copied, pasted, undid, redid, auto-laid out, saved and reloaded a workflow canvas; AI Operations loaded its authenticated incident queue.')
  } finally {
    await Promise.all([contextA.close(), contextB.close()])
    await browser.close()
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
