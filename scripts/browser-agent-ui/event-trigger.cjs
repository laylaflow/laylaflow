// Event trigger node: its panel shows the connection/config fields and the live polling status, and the poll interval
// can actually be typed (clamping happens on blur, not on every keystroke).
const { chromium } = require('playwright')
const { BASE, ok, install, makeState, main } = require('./lib.cjs')

const DEF = { nodes: [
  { id: 'evt', type: 'event_trigger', position: { x: 0, y: 100 }, data: { label: 'New email', integration: 'gmail', event: 'new_email', credentialId: '', config: { query: 'is:unread' }, pollIntervalSeconds: 300, enabled: true } },
  { id: 'a', type: 'set_variable', position: { x: 300, y: 100 }, data: { label: 'Step A', variableName: 'a', value: '1' } },
], edges: [{ id: 'e1', source: 'evt', target: 'a', sourceHandle: 'source-1', targetHandle: 'target-1' }], variables: [] }

main('event-trigger', async r => {
  const browser = await chromium.launch()
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 900 } })).newPage()
  const errors = []; page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(() => { try { window.localStorage.setItem('flowpilot.onboarding-tour-seen-v1', '1') } catch { /* private mode */ } })
  await install(page, makeState({ role: 'owner' }))
  await page.route('**/api/v1/circuit-breakers**', route => route.fulfill(ok({ breakers: {} })))
  await page.route('**/api/v1/event-triggers**', route => route.fulfill(ok([{ id: 'evt-1', enabled: true, last_polled_at: '2026-11-19T08:00:00Z', next_poll_at: '2026-11-19T08:05:00Z', last_error: 'Paused: the plan run limit is reached.' }])))
  await page.route('**/api/v1/workflows**', route => {
    const u = new URL(route.request().url())
    if (u.pathname === '/api/v1/workflows') return route.fulfill(ok({ data: [{ id: 'w1', name: 'Mail flow', description: '', project_id: 'p-1', is_active: false, is_valid: true, version: 1, updated_at: '2026-11-10T10:00:00Z' }] }))
    return route.fulfill(ok({ id: 'w1', name: 'Mail flow', project_id: 'p-1', definition: DEF, version: 1, is_active: false, is_valid: true }))
  })
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.getByText('Mail flow').first().click()
  await page.locator('.react-flow__node').first().waitFor({ timeout: 15000 })
  await page.keyboard.press('Escape')
  await page.locator('.react-flow__node[data-id="evt"]').click()

  const interval = page.getByLabel('Poll interval in seconds')
  await interval.waitFor({ timeout: 8000 })
  r.check('selecting the trigger shows its panel with the interval field', await interval.inputValue() === '300')

  await interval.fill('')
  await interval.pressSequentially('600')
  r.check('typing 600 keeps 600 (no snap back to 300 after the first digit)', await interval.inputValue() === '600')
  await interval.blur()
  r.check('and it is still 600 after leaving the field', await interval.inputValue() === '600')

  await interval.fill('5'); await interval.blur()
  r.check('a value below the minimum is corrected on blur', await interval.inputValue() === '300')

  const status = page.getByTestId('event-trigger-status')
  await status.waitFor({ timeout: 8000 })
  const text = await status.innerText()
  r.check('the polling status shows enabled, last polled and the pause reason', /Enabled/.test(text) && /Last polled/.test(text) && /plan run limit/.test(text), text)
  r.check('no page errors', errors.length === 0, errors.join(' | '))
  await browser.close()
})
