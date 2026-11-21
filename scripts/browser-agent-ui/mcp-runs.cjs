// MCP run requests in the Approvals inbox: a reviewer sees the workflow and a redacted input preview and decides.
// Real page, mocked API (proves what the page shows and sends, not that the server enforces the rules).
const { chromium } = require('playwright')
const { BASE, ok, err, makeState, install, main } = require('./lib.cjs')

const iso = d => new Date(Date.now() + d * 86400000).toISOString()
const run = (id, over = {}) => ({ id, workflowName: `Workflow ${id}`, tokenName: 'ci-token', inputPreview: JSON.stringify({ order: id, api_key: '[redacted]' }), inputTruncated: false, requestedByYou: false, createdAt: iso(-0.01), expiresAt: iso(1), ...over })

async function open(browser, role, initial) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 1600 } })).newPage()
  const s = { items: initial.items, soleReviewer: initial.soleReviewer ?? false, decisions: [], refusal: null, errors: [] }
  page.on('pageerror', e => s.errors.push(e.message))
  await install(page, makeState({ role }))
  await page.route('**/api/v1/mcp-run-requests**', async route => {
    const req = route.request()
    const m = new URL(req.url()).pathname.match(/mcp-run-requests\/([^/]+)$/)
    if (m && req.method() === 'POST') {
      const body = JSON.parse(req.postData() || '{}')
      s.decisions.push({ id: decodeURIComponent(m[1]), decision: body.decision })
      if (s.refusal) return route.fulfill(err(s.refusal.status, s.refusal.message))
      s.items = s.items.filter(i => i.id !== decodeURIComponent(m[1]))
      return route.fulfill(ok({ status: body.decision === 'approve' ? 'started' : 'rejected', executionId: 'e-1' }))
    }
    return route.fulfill(ok({ count: s.items.length, items: s.items, soleReviewer: s.soleReviewer }))
  })
  await page.route('**/api/v1/approvals**', r => r.fulfill(ok([])))
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' })
  const nav = page.getByRole('button', { name: /^Approvals/ }).first()
  if (role === 'member') await page.waitForTimeout(1500)
  else await nav.click({ timeout: 30000 })
  return { page, s }
}

main('mcp-runs', async ({ check }) => {
  const browser = await chromium.launch()
  try {
    {
      const { page, s } = await open(browser, 'owner', { items: [run('a'), run('b')] })
      const card = page.getByTestId('mcp-runs-card')
      await card.waitFor({ timeout: 30000 })
      check('the card lists the waiting runs with a count', /waiting \(2\)/.test(await card.innerText()))
      check('a reviewer sees the redacted preview, never a raw secret', (await card.innerText()).includes('[redacted]'))
      await card.getByRole('button', { name: 'Approve' }).first().click()
      await page.waitForFunction(() => document.querySelector('[data-testid="mcp-runs-card"]')?.innerText.includes('waiting (1)'), null, { timeout: 15000 })
      check('approve sends the decision for that run only', s.decisions.length === 1 && s.decisions[0].id === 'a' && s.decisions[0].decision === 'approve')
      await card.getByRole('button', { name: 'Reject' }).first().click()
      await page.getByTestId('mcp-runs-card').waitFor({ state: 'detached', timeout: 15000 })
      check('reject sends a reject and the card disappears when none are left', s.decisions[1].decision === 'reject')
      check('no page errors', s.errors.length === 0, s.errors.join('; '))
      await page.context().close()
    }
    {
      const { page, s } = await open(browser, 'admin', { items: [run('own', { requestedByYou: true })], soleReviewer: false })
      const card = page.getByTestId('mcp-runs-card')
      await card.waitFor({ timeout: 30000 })
      check('your own token\'s run needs another reviewer and Approve is disabled', await card.getByRole('button', { name: 'Approve' }).isDisabled() && /needs another reviewer/.test(await card.innerText()))
      check('you can still reject your own request', await card.getByRole('button', { name: 'Reject' }).isEnabled())
      check('nothing was sent', s.decisions.length === 0)
      await page.context().close()
    }
    {
      const { page } = await open(browser, 'owner', { items: [run('solo', { requestedByYou: true })], soleReviewer: true })
      const card = page.getByTestId('mcp-runs-card')
      await card.waitFor({ timeout: 30000 })
      check('the only reviewer may approve their own token\'s run', await card.getByRole('button', { name: 'Approve' }).isEnabled())
      await page.context().close()
    }
    {
      const { page, s } = await open(browser, 'owner', { items: [run('x')] })
      s.refusal = { status: 409, message: 'This run was already decided' }
      const card = page.getByTestId('mcp-runs-card')
      await card.waitFor({ timeout: 30000 })
      await card.getByRole('button', { name: 'Approve' }).click()
      await page.getByText('This run was already decided').first().waitFor({ timeout: 15000 })
      check('a refused decision shows the server\'s message', true)
      await page.context().close()
    }
    {
      const { page, s } = await open(browser, 'member', { items: [run('m')] })
      await page.waitForTimeout(1500)
      check('a member has no Approvals entry to open, so no way to reach the card', await page.getByRole('button', { name: /^Approvals/ }).count() === 0)
      await page.context().close()
    }
  } finally { await browser.close() }
})
