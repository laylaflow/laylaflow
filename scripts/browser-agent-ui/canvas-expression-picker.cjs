// Canvas expression picker: real canvas page, mocked API. Covers the Data Store condition row layout, the 32px
// single-line expression input, the live preview (variables resolved, secrets shown as [Secret]) and the LayPilot
// Trigger in the Triggers palette and its inspector.
const { chromium } = require('playwright')
const { BASE, ok, install, makeState, main } = require('./lib.cjs')

const DEF = { nodes: [
  { id: 'jv', type: 'jarvis_trigger', position: { x: 0, y: 100 }, data: { label: 'LayPilot Trigger', triggerKeywords: ['status'], channels: ['web'] } },
  { id: 'ds', type: 'data_store', position: { x: 320, y: 100 }, data: {
    label: 'Find leads', operation: 'search_rows', storeName: 'Leads',
    conditions: [{ column: 'status', op: 'eq', value: 'Approved' }],
  } },
  { id: 'df', type: 'data_store', position: { x: 640, y: 100 }, data: {
    label: 'Find one', operation: 'find', storeName: 'Leads',
    equals: 'Hi {{ vars.REGION }} {{ vars.API_TOKEN }}',
  } },
], edges: [
  { id: 'e1', source: 'jv', target: 'ds', sourceHandle: 'source-1', targetHandle: 'target-1' },
], variables: [] }

main('canvas-expression-picker', async r => {
  const browser = await chromium.launch()
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage()
  const errors = []; page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(() => { try { window.localStorage.setItem('laylaflow.onboarding-tour-seen-v1', '1') } catch { /* private mode */ } })
  await install(page, makeState({ role: 'owner' }))
  await page.route('**/api/v1/circuit-breakers**', route => route.fulfill(ok({ breakers: {} })))
  await page.route('**/api/v1/variables', route => route.fulfill(ok({ variables: [
    { key: 'REGION', value: 'eu-west', environment: 'all', hasValue: false },
    { key: 'API_TOKEN', value: '', environment: 'all', hasValue: true },
  ] })))
  await page.route('**/api/v1/data-stores/s1/rows**', route => route.fulfill(ok({ rows: [{ key: 'k1', value: { status: 'Approved' } }] })))
  await page.route('**/api/v1/data-stores/s1**', route => route.fulfill(ok({ id: 's1', name: 'Leads', columns: [{ name: 'status', type: 'text' }] })))
  await page.route('**/api/v1/data-stores**', route => route.fulfill(ok({ dataStores: [{ id: 's1', name: 'Leads', rowCount: 1 }] })))
  await page.route('**/api/v1/workflows**', route => {
    const u = new URL(route.request().url())
    if (u.pathname === '/api/v1/workflows') return route.fulfill(ok({ data: [{ id: 'w1', name: 'Demo flow', description: '', project_id: 'p-1', is_active: false, is_valid: true, version: 1, updated_at: '2026-11-10T10:00:00Z' }] }))
    return route.fulfill(ok({ id: 'w1', name: 'Demo flow', project_id: 'p-1', definition: DEF, version: 1, is_active: false, is_valid: true }))
  })
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' })
  await page.getByText('Demo flow').first().click()
  await page.locator('.react-flow__node').first().waitFor({ timeout: 15000 })
  await page.keyboard.press('Escape')

  // LayPilot Trigger in the palette and the inspector.
  r.check('LayPilot Trigger is listed in the palette', await page.getByTestId('step-palette-item-jarvis_trigger').count() === 1)
  await page.locator('.react-flow__node[data-id="jv"]').click({ position: { x: 20, y: 10 } })
  await page.waitForTimeout(300)
  r.check('LayPilot Trigger opens its inspector', (await page.locator('body').innerText()).includes('LayPilot Trigger'))

  // Data Store: open the step.
  await page.locator('.react-flow__node[data-id="ds"]').click({ position: { x: 20, y: 10 } })
  await page.getByTestId('query-value-0').waitFor({ timeout: 5000 })

  // Condition value row layout.
  const input = await page.getByTestId('query-value-0').boundingBox()
  const panel = await page.getByTestId('step-palette').boundingBox()
  const picker = await page.getByTestId('query-value-0').locator('xpath=following-sibling::*[1]').boundingBox().catch(() => null)
  r.check('condition value input is a 32px row', input && Math.abs(input.height - 32) <= 1)
  r.check('condition value input stays inside the viewport', input && input.x >= 0 && input.x + input.width <= 1400)
  r.check('the Map / ƒx button sits on the same row, to the right', picker && Math.abs((picker.y + picker.height / 2) - (input.y + input.height / 2)) < 12 && picker.x >= input.x + input.width - 1)
  r.check('the Map / ƒx button does not overflow the page', picker && picker.x + picker.width <= 1400)
  void panel

  // Equals: single-line height and live preview.
  await page.locator('.react-flow__node[data-id="df"]').click({ position: { x: 20, y: 10 } })
  await page.getByTestId('data-store-equals').waitFor({ timeout: 5000 })
  const eq = await page.getByTestId('data-store-equals').boundingBox()
  r.check('Equals is a 32px single-line expression input', eq && Math.abs(eq.height - 32) <= 1)
  await page.getByTestId('expression-preview').first().waitFor({ timeout: 8000 })
  const preview = await page.getByTestId('expression-preview').first().innerText()
  r.check('preview resolves a workspace variable', preview.includes('eu-west'))
  r.check('preview shows a secret as [Secret]', preview.includes('[Secret]'))
  r.check('preview never shows a secret value', !preview.includes('undefined'))
  r.check('no page errors', errors.length === 0)
  await browser.close()
})
