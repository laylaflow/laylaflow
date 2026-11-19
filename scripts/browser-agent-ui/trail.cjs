// Agent playground: the decision trail under each recent run (good, failed, old without a trail, hostile names), real page, mocked API.
const { chromium } = require('playwright')
const { BASE, ok, makeState, install, main } = require('./lib.cjs')
const run = (id, over) => ({ id, user_id: 'u', project_id: null, provider: 'openai', model: 'gpt-4o', status: 'completed', tool_count: 0, enabled_tool_count: 0, prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, error_code: null, started_at: '2026-11-11T05:00:00Z', finished_at: '2026-11-11T05:00:05Z', created_at: '2026-11-11T05:00:00Z', project_name: null, actions: [], ...over })
const RUNS = [
  run('good', { trace: { version: 1, droppedSteps: 0, stopReason: 'answered', uncertainty: ['tool_error', 'answered_after_tool_error'], steps: [
    { step: 1, kind: 'tool', tool: 'github_list_issues', argKeys: ['repo', 'state'], outcome: 'ok', resultChars: 1200 },
    { step: 2, kind: 'tool', tool: 'jira_get', argKeys: [], outcome: 'error', resultChars: 40 },
    { step: 3, kind: 'answer', answerChars: 400 }] } }),
  run('failed', { status: 'failed', error_code: 'EXECUTION_LIMIT_REACHED', trace: { version: 1, droppedSteps: 0, stopReason: 'max_iterations', uncertainty: ['no_answer'], steps: [] } }),
  run('old', { trace: null }),
  run('hostile', { trace: { version: 1, droppedSteps: 0, stopReason: 'answered', uncertainty: [], steps: [{ step: 1, kind: 'tool', tool: '<img src=x onerror=window.__pwned=1>', argKeys: ['sk-live-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'], outcome: 'ok' }] } }),
]
main('agent-run-trail', async ({ check }) => {
  const browser = await chromium.launch()
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 1500 } })).newPage()
  const errors = []; page.on('pageerror', e => errors.push(e.message))
  await install(page, makeState({ role: 'owner' }))
  await page.route('**/api/v1/ai/agent/proposals**', route => route.fulfill(ok([])))
  await page.route('**/api/v1/mcp-servers', route => route.fulfill(ok([])))
  await page.route('**/api/v1/credentials**', route => route.fulfill(ok([])))
  await page.route('**/api/v1/ai/agent/runs', route => route.fulfill(ok(RUNS)))
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: /^AI Agent/ }).first().click({ timeout: 30000 })
  await page.waitForSelector('text=Recent agent runs', { timeout: 30000 })
  const entries = page.locator('details')
  await entries.first().waitFor({ timeout: 30000 })
  check('four runs listed', (await entries.count()) === 4, String(await entries.count()))
  await entries.nth(0).locator('summary').click()
  const t0 = entries.nth(0).getByTestId('run-trail')
  check('good run: finished badge', await t0.getByText('Finished with an answer').isVisible())
  check('good run: step with argument names', await t0.getByText('Called github_list_issues · with repo, state · worked · 1,200 characters back').isVisible())
  check('good run: failed tool in red', await t0.locator('li.text-rose-600').count() === 1)
  check('good run: uncertainty warns', await t0.getByText('The answer came after a failed tool call, so check it').isVisible())
  check('good run: states what is not stored', await t0.getByText(/not its reasoning/).isVisible())
  await entries.nth(1).locator('summary').click()
  const t1 = entries.nth(1).getByTestId('run-trail')
  check('failed run: reason shown', await t1.getByText('Stopped: reached the iteration limit').isVisible())
  check('failed run: says no answer', await t1.getByText('The run did not produce an answer').isVisible())
  await entries.nth(2).locator('summary').click()
  check('old run: absent message, no crash', await entries.nth(2).getByText('No decision trail was recorded for this run.').isVisible())
  await entries.nth(3).locator('summary').click()
  const t3 = entries.nth(3).getByTestId('run-trail')
  const html = await t3.innerHTML()
  check('hostile: no injected element', !html.includes('<img') && (await t3.locator('img').count()) === 0)
  check('hostile: nothing executed', (await page.evaluate(() => window.__pwned)) === undefined)
  check('hostile: long key hidden', !html.includes('sk-live') && html.includes('(hidden)'))
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200))
  await browser.close()
})
