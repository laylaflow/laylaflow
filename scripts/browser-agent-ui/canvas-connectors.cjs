// Canvas connectors: drop a dragged connector on empty canvas to get the "pick next step" menu (the new step lands where
// the connector was let go and is joined to it), and drag an existing connector's end onto another step to move it.
const { chromium } = require('playwright')
const { BASE, ok, install, makeState, main } = require('./lib.cjs')

const DEF = { nodes: [
  { id: 'start', type: 'manual_trigger', position: { x: 0, y: 100 }, data: { label: 'Start' } },
  { id: 'a', type: 'set_variable', position: { x: 300, y: 100 }, data: { label: 'Step A', variableName: 'a', value: '1' } },
  { id: 'b', type: 'set_variable', position: { x: 600, y: 0 }, data: { label: 'Step B', variableName: 'b', value: '2' } },
  { id: 'c', type: 'set_variable', position: { x: 600, y: 240 }, data: { label: 'Step C', variableName: 'c', value: '3' } },
], edges: [
  { id: 'e1', source: 'start', target: 'a', sourceHandle: 'source-1', targetHandle: 'target-1' },
  { id: 'e2', source: 'a', target: 'b', sourceHandle: 'source-1', targetHandle: 'target-1' },
], variables: [] }

// The port pill sits on the very end of the line, so the connector is grabbed on the left rim of its grab circle, just short of the pill.
const rim = async loc => { const b = await loc.boundingBox(); return { x: b.x + 2, y: b.y + b.height / 2 } }
const centre = async loc => { const b = await loc.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }

main('canvas-connectors', async r => {
  const browser = await chromium.launch()
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 900 } })).newPage()
  const errors = []; page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(() => { try { window.localStorage.setItem('laylaflow.onboarding-tour-seen-v1', '1') } catch { /* private mode */ } })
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
  await page.waitForTimeout(500)

  // 1. Drop a connector from Step C's output on empty canvas.
  r.check('starts with 4 steps and 2 connectors', await page.locator('.react-flow__node').count() === 4 && await page.locator('[data-testid="flow-edge"]').count() === 2)
  const out = await centre(page.locator('.react-flow__node[data-id="c"] .react-flow__handle.source'))
  const drop = { x: out.x + 220, y: out.y + 120 }
  await page.mouse.move(out.x, out.y); await page.mouse.down(); await page.mouse.move(drop.x, drop.y, { steps: 10 }); await page.mouse.up()
  const search = page.getByPlaceholder('Type a command or search…')
  await search.waitFor({ timeout: 5000 })
  r.check('letting go on empty canvas opens the step menu', await search.count() === 1)
  await search.fill('Slack Message')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelectorAll('.react-flow__node').length === 5, null, { timeout: 5000 })
  r.check('the chosen step is added and joined to Step C', await page.locator('[data-testid="flow-edge"]').count() === 3)
  const added = await centre(page.locator('.react-flow__node').last())
  r.check('and it lands near where the connector was dropped', Math.abs(added.x - drop.x) < 260 && Math.abs(added.y - drop.y) < 120, JSON.stringify({ added, drop }))

  // 2. A plain drop on a step still just connects, with no menu.
  await page.getByPlaceholder('Type a command or search…').waitFor({ state: 'detached', timeout: 5000 })
  const inC = await centre(page.locator('.react-flow__node[data-id="c"] .react-flow__handle.target'))
  const outA = await centre(page.locator('.react-flow__node[data-id="a"] .react-flow__handle.source'))
  await page.mouse.move(outA.x, outA.y); await page.mouse.down(); await page.mouse.move(inC.x, inC.y, { steps: 10 }); await page.mouse.up()
  await page.waitForTimeout(400)
  r.check('dropping on a step connects without opening the menu', await page.getByPlaceholder('Type a command or search…').count() === 0 && await page.locator('[data-testid="flow-edge"]').count() === 4)

  // 3. Move the end of the A to B connector over to Step C... which A already reaches, so use a refused move first.
  const edgeAB = page.locator('[data-testid="flow-edge"][data-edge-id="e2"]')
  const anchor = page.locator('.react-flow__edge[data-id="e2"] .react-flow__edgeupdater-target')
  await edgeAB.hover({ force: true }).catch(() => {})
  const target = await rim(anchor.first())
  const inStart = await centre(page.locator('.react-flow__node[data-id="start"] .react-flow__handle.source'))
  // Refused: Step A would end up feeding the trigger.
  await page.mouse.move(target.x, target.y); await page.mouse.down(); await page.mouse.move(inStart.x, inStart.y, { steps: 10 }); await page.mouse.up()
  await page.waitForTimeout(400)
  r.check('a refused move leaves the connector where it was', await page.locator('[data-testid="flow-edge"][data-edge-id="e2"]').count() === 1)

  // Accepted: move the end from Step B to the added Slack step (a free input). Fit the view first so every step is on screen.
  await page.mouse.click(700, 820)
  await page.locator('.react-flow__controls-fitview').click()
  await page.waitForTimeout(700)
  const slackIn = await centre(page.locator('.react-flow__node').last().locator('.react-flow__handle.target'))
  const target2 = await rim(page.locator('.react-flow__edge[data-id="e2"] .react-flow__edgeupdater-target').first())
  await page.mouse.move(target2.x, target2.y); await page.mouse.down(); await page.mouse.move(slackIn.x, slackIn.y, { steps: 12 }); await page.mouse.up()
  await page.waitForTimeout(500)
  const moved = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="flow-edge"][data-edge-id="e2"]')
    return Boolean(el)
  })
  r.check('moving the end onto another step keeps the same connector (same count)', moved && await page.locator('[data-testid="flow-edge"]').count() === 4)
  const bHasInput = await page.evaluate(() => [...document.querySelectorAll('.react-flow__edge')].some(e => e.getAttribute('data-id') === 'e2' && / to b$/.test(e.getAttribute('aria-label') || '')))
  r.check('the connector no longer ends at Step B', !bHasInput, (await page.locator('.react-flow__edge[data-id="e2"]').getAttribute('aria-label')) || '')
  if (process.env.SUBNODE_SCREENSHOT) await page.screenshot({ path: process.env.SUBNODE_SCREENSHOT })
  r.check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200))
  await browser.close()
})
