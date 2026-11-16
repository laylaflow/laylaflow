// Canvas sub-nodes: real canvas page, mocked API. An AI step shows a Chat Model port; "+" adds a Chat Model node under it,
// joined by a dashed connector; the step's own model fields give way to the plugged-in model.
const { chromium } = require('playwright')
const { BASE, ok, install, makeState, main } = require('./lib.cjs')

const DEF = { nodes: [
  { id: 'hook', type: 'webhook_trigger', position: { x: 0, y: 100 }, data: { label: 'Webhook', path: 'x', method: 'POST' } },
  { id: 'ai', type: 'ai_agent', position: { x: 300, y: 100 }, data: { label: 'Triage AI', provider: 'openai', model: 'gpt-4o-mini', userMessage: 'hi', maxTokens: 500 } },
  { id: 'set', type: 'set_variable', position: { x: 600, y: 100 }, data: { label: 'Save' } },
], edges: [
  { id: 'e1', source: 'hook', target: 'ai', sourceHandle: 'source-1', targetHandle: 'target-1' },
  { id: 'e2', source: 'ai', target: 'set', sourceHandle: 'source-1', targetHandle: 'target-1' },
], variables: [] }

main('canvas-subnodes', async r => {
  const browser = await chromium.launch()
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage()
  const errors = []; page.on('pageerror', e => errors.push(e.message))
  // The first-run product tour covers the canvas; mark it as seen like a returning user.
  // eslint-disable-next-line no-undef -- runs inside the browser page
  await page.addInitScript(() => { try { window.localStorage.setItem('flowpilot.onboarding-tour-seen-v1', '1') } catch { /* private mode */ } })
  await install(page, makeState({ role: 'owner' }))
  await page.route('**/api/v1/circuit-breakers**', route => route.fulfill(ok({ breakers: {} })))
  await page.route('**/api/v1/workflows**', route => {
    const u = new URL(route.request().url())
    if (u.pathname === '/api/v1/workflows') return route.fulfill(ok({ data: [{ id: 'w1', name: 'Demo flow', description: '', project_id: 'p-1', is_active: false, is_valid: true, version: 1, updated_at: '2026-11-10T10:00:00Z' }] }))
    return route.fulfill(ok({ id: 'w1', name: 'Demo flow', project_id: 'p-1', definition: DEF, version: 1, is_active: false, is_valid: true }))
  })
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.getByText('Demo flow').first().click()
  await page.locator('.react-flow__node').first().waitFor({ timeout: 15000 })
  await page.keyboard.press('Escape')

  r.check('AI step shows empty Chat Model and Memory ports', await page.getByTestId('port-model').count() === 1 && await page.getByTestId('port-memory').count() === 1 && (await page.getByText('Chat Model *').count()) === 1 && (await page.getByText('Memory *').count()) === 1)
  r.check('no Chat Model node yet', await page.getByTestId('chat-model-node').count() === 0)

  await page.locator('[data-testid="add-subnode"][data-port="model"]').click()
  await page.getByTestId('chat-model-node').waitFor({ timeout: 5000 })
  r.check('"+" adds one Chat Model node', await page.getByTestId('chat-model-node').count() === 1)
  r.check('it is joined by a dashed attach connector', await page.getByTestId('attach-edge').count() === 1)
  r.check('the Chat Model "+" is gone once that port is filled', await page.locator('[data-testid="add-subnode"][data-port="model"]').count() === 0)

  await page.locator('.react-flow__node[data-id="ai"]').click({ position: { x: 20, y: 10 } })
  await page.getByTestId('model-from-sub-node').waitFor({ timeout: 5000 })
  r.check('step panel says the model comes from the Chat Model', await page.getByTestId('model-from-sub-node').count() === 1)

  await page.locator('[data-testid="chat-model-node"]').click()
  await page.waitForTimeout(300)
  r.check('Chat Model panel offers model fields and not the step note', await page.getByTestId('model-from-sub-node').count() === 0)
  // The Memory port sits next to the Chat Model port; its "+" adds a Memory node with its own dashed connector.
  r.check('the Memory port is still open', await page.getByTestId('port-memory').count() === 1 && await page.getByText('Memory *').count() === 1)
  await page.locator('[data-testid="add-subnode"][data-port="memory"]').click()
  await page.getByTestId('memory-node').waitFor({ timeout: 5000 })
  r.check('"+" adds one Memory node', await page.getByTestId('memory-node').count() === 1)
  r.check('both sub-nodes are joined by dashed connectors', await page.getByTestId('attach-edge').count() === 2)
  const cm = await page.getByTestId('chat-model-node').boundingBox(), mem = await page.getByTestId('memory-node').boundingBox()
  r.check('the two sub-nodes do not overlap', Boolean(cm && mem && (mem.x >= cm.x + cm.width - 1 || cm.x >= mem.x + mem.width - 1)))
  await page.getByTestId('memory-node').click()
  await page.getByTestId('memory-note').waitFor({ timeout: 5000 })
  r.check('Memory panel offers scope choice and the read-only note', await page.getByTestId('memory-scopes').count() === 1 && /Read-only/.test(await page.getByTestId('memory-note').innerText()))
  await page.locator('.react-flow__node[data-id="ai"]').click({ position: { x: 20, y: 10 } })
  await page.getByTestId('memory-from-sub-node').waitFor({ timeout: 5000 })
  r.check('step panel says its notes come from the Memory', await page.getByTestId('memory-from-sub-node').count() === 1)
  if (process.env.SUBNODE_SCREENSHOT) await page.screenshot({ path: process.env.SUBNODE_SCREENSHOT })
  r.check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200))
  await browser.close()
})
