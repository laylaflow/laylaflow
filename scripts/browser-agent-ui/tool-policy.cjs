// Agent Tool Policy page: allowed integrations, MCP and proposal switches, limits, resource limits (including MCP
// servers), owner / admin / member access. Real page, mocked API.
const { chromium } = require('playwright')
const { BASE, ok, makeState, install, main } = require('./lib.cjs')

const DEFAULT = { allowedIntegrations: null, mcpEnabled: true, proposalsEnabled: true, maxToolCalls: null, maxIterations: null, allowedResources: null }

async function open(browser, role, initial = DEFAULT) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 1500 } })).newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('dialog', d => d.accept())
  const s = { policy: initial, calls: [], puts: () => s.calls.filter(c => c.m === 'PUT') }
  await install(page, makeState({ role }))
  await page.route('**/api/v1/ai/agent-tool-policy', async route => {
    const r = route.request()
    const body = r.postData() ? JSON.parse(r.postData()) : null
    s.calls.push({ m: r.method(), body })
    if (r.method() === 'PUT') { s.policy = body; return route.fulfill(ok({ policy: body })) }
    return route.fulfill(ok({ policy: s.policy }))
  })
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: /Agent Tool Policy/ }).first().click({ timeout: 30000 })
  await page.getByRole('heading', { name: 'Agent Tool Policy' }).waitFor({ timeout: 30000 })
  return { page, s, errors }
}

main('agent-tool-policy', async ({ check }) => {
  const browser = await chromium.launch()

  {
    const { page, s, errors } = await open(browser, 'owner')
    await page.waitForSelector('text=No extra restrictions')
    check('shows the unrestricted summary', true)
    check('reset button is disabled when nothing is restricted', await page.getByRole('button', { name: 'Remove all restrictions' }).isDisabled())
    await page.getByRole('switch', { name: /Only allow the integrations/ }).click()
    await page.getByRole('button', { name: 'Save policy' }).click(); await page.waitForTimeout(300)
    check('restricting with nothing picked is refused before any request', s.puts().length === 0)
    await page.locator('label', { hasText: 'github' }).first().locator('input').check()
    await page.locator('label', { hasText: 'airtable' }).first().locator('input').check()
    await page.getByRole('switch', { name: /Allow MCP tools/ }).click()
    await page.getByLabel(/Tool calls per run/).fill('7')
    await page.getByLabel(/Iterations per run/).fill('99')
    await page.getByRole('button', { name: 'Save policy' }).click(); await page.waitForTimeout(300)
    check('an out-of-range limit is refused before any request', s.puts().length === 0)
    await page.getByLabel(/Iterations per run/).fill('4')
    await page.getByRole('button', { name: 'Save policy' }).click(); await page.waitForTimeout(600)
    // The order of the allowed list carries no meaning, so it is compared sorted.
    const sent = s.puts()[0]?.body
    check('the save carries exactly the choices made', JSON.stringify({ ...sent, allowedIntegrations: [...(sent?.allowedIntegrations ?? [])].sort() }) === JSON.stringify({ allowedIntegrations: ['airtable', 'github'], mcpEnabled: false, proposalsEnabled: true, maxToolCalls: 7, maxIterations: 4, allowedResources: null }), JSON.stringify(sent))
    check('the summary reflects the saved policy', await page.locator('text=2 integrations allowed').count() === 1)
    await page.getByRole('button', { name: 'Remove all restrictions' }).click(); await page.waitForTimeout(600)
    check('reset sends the default policy and the page shows no restrictions', JSON.stringify(s.puts().pop()?.body) === JSON.stringify(DEFAULT) && await page.locator('text=No extra restrictions').count() === 1)
    check('no page errors (owner)', errors.length === 0, errors.join(' | ').slice(0, 200))
    await page.context().close()
  }

  {
    const { page, s, errors } = await open(browser, 'owner', { ...DEFAULT, allowedResources: { github: ['acme/site'], stripe: ['x'] } })
    await page.waitForSelector('[data-testid="resource-limits"]')
    const github = page.locator('#tp-res-github')
    check('resource limits: shows the saved GitHub limit and empty boxes elsewhere', (await github.inputValue()) === 'acme/site' && (await page.locator('#tp-res-notion').inputValue()) === '')
    check('resource limits: there is a box for MCP servers', await page.locator('#tp-res-mcp').isVisible() && await page.getByText(/MCP server ids; every tool on a listed server is allowed/).isVisible())
    check('resource limits: the summary and a limit set elsewhere are mentioned', await page.getByText(/resource limits on github, stripe/).isVisible() && await page.getByText(/Limits set elsewhere for stripe are kept/).isVisible())
    await github.fill('acme/site\nacme/docs')
    await page.locator('#tp-res-google_sheets').fill('1AbC_dEf-123')
    await page.locator('#tp-res-notion').fill('has space')
    await page.getByRole('button', { name: 'Save policy' }).click(); await page.waitForTimeout(300)
    check('resource limits: an invalid resource is refused before any request', s.puts().length === 0)
    await page.locator('#tp-res-notion').fill('')
    await page.locator('#tp-res-mcp').fill('mcp-1\nmcp-2')
    await page.getByRole('button', { name: 'Save policy' }).click(); await page.waitForTimeout(500)
    check('resource limits: the lists are saved (MCP servers included) and the other limit is kept',
      JSON.stringify(s.puts()[0]?.body.allowedResources) === JSON.stringify({ stripe: ['x'], github: ['acme/site', 'acme/docs'], google_sheets: ['1AbC_dEf-123'], mcp: ['mcp-1', 'mcp-2'] }), JSON.stringify(s.puts()[0]?.body.allowedResources))
    for (const id of ['github', 'google_sheets', 'mcp']) await page.locator(`#tp-res-${id}`).fill('')
    await page.getByRole('button', { name: 'Save policy' }).click(); await page.waitForTimeout(500)
    check('resource limits: clearing every box leaves only the limit set elsewhere', JSON.stringify(s.puts().pop().body.allowedResources) === JSON.stringify({ stripe: ['x'] }))
    check('no page errors (resource limits)', errors.length === 0, errors.join(' | ').slice(0, 200))
    await page.context().close()
  }

  {
    const { page, errors } = await open(browser, 'admin')
    check('an admin can open the page and sees the MCP server box', await page.locator('#tp-res-mcp').isVisible() && errors.length === 0)
    await page.context().close()
  }

  {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 1100 } })).newPage()
    await install(page, makeState({ role: 'member' }))
    await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: /Agent Memory/ }).first().waitFor({ timeout: 30000 })
    check('a member does not see the Agent Tool Policy entry', await page.getByRole('button', { name: /Agent Tool Policy/ }).count() === 0)
    await page.context().close()
  }
  await browser.close()
})
