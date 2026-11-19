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
  await page.addInitScript(() => { try { window.localStorage.setItem('flowpilot.onboarding-tour-seen-v1', '1') } catch { /* private mode */ } })
  await install(page, makeState({ role: 'owner' }))
  await page.route('**/api/v1/circuit-breakers**', route => route.fulfill(ok({ breakers: {} })))
  await page.route('**/api/v1/workflows**', route => {
    const u = new URL(route.request().url())
    if (u.pathname === '/api/v1/workflows') return route.fulfill(ok({ data: [{ id: 'w1', name: 'Demo flow', description: '', project_id: 'p-1', is_active: false, is_valid: true, version: 1, updated_at: '2026-11-10T10:00:00Z' }] }))
    return route.fulfill(ok({ id: 'w1', name: 'Demo flow', project_id: 'p-1', definition: DEF, version: 1, is_active: false, is_valid: true }))
  })
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' })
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
  // Tools: the port takes several; each Tool is its own node, and a change request is an opt-in on that Tool.
  r.check('the Tools port is open', await page.getByTestId('port-tools').count() === 1 && await page.getByText('Tools *').count() === 1)
  await page.locator('[data-testid="add-subnode"][data-port="tools"]').click()
  await page.getByTestId('tool-node').first().waitFor({ timeout: 5000 })
  r.check('"+" adds a Tool node', await page.getByTestId('tool-node').count() === 1)
  r.check('the Tools "+" stays so a second Tool can be added', await page.locator('[data-testid="add-subnode"][data-port="tools"]').count() === 1)
  await page.locator('[data-testid="add-subnode"][data-port="tools"]').click()
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="tool-node"]').length === 2, null, { timeout: 5000 })
  r.check('a second Tool is added', await page.getByTestId('tool-node').count() === 2)
  r.check('every sub-node has its own dashed connector', await page.getByTestId('attach-edge').count() === 4)
  const boxes = await page.getByTestId('tool-node').evaluateAll(list => list.map(item => { const b = item.getBoundingClientRect(); return { x: b.x, w: b.width, y: b.y } }))
  r.check('the two Tools do not overlap', boxes.length === 2 && (boxes[0].x + boxes[0].w <= boxes[1].x + 1 || boxes[1].x + boxes[1].w <= boxes[0].x + 1))
  await page.getByTestId('tool-node').first().click()
  await page.getByTestId('tool-note').waitFor({ timeout: 5000 })
  r.check('Tool panel explains it is read-only and acts as the saver', /only read/.test(await page.getByTestId('tool-note').innerText()) && /last saved/.test(await page.getByTestId('tool-note').innerText()))
  r.check('a new Tool starts read only and asks for a credential', /choose a credential/.test(await page.getByTestId('tool-node-summary').first().innerText()))
  await page.getByTestId('tool-proposals').click()
  r.check('the change-request switch is an opt-in on that Tool', await page.getByTestId('tool-proposals').getAttribute('aria-checked') === 'true')
  await page.locator('.react-flow__node[data-id="ai"]').click({ position: { x: 20, y: 10 } })
  await page.getByTestId('tools-from-sub-node').waitFor({ timeout: 5000 })
  r.check('step panel says it may read from its Tools', await page.getByTestId('tools-from-sub-node').count() === 1)
  if (process.env.SUBNODE_SCREENSHOT) await page.screenshot({ path: process.env.SUBNODE_SCREENSHOT })
  r.check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200))
  await browser.close()
})
