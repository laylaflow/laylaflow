// Agent Memory page: real page, mocked API. Covers the owner and member views, approve / add / correct / delete,
// the download of notes, and the decision trail under each finished sub-agent.
const { chromium } = require('playwright')
const { BASE, ok, err, install, makeState, main } = require('./lib.cjs')
const iso = d => new Date(Date.now() + d * 86400000).toISOString()

const DELEGATIONS = [
  { childRunId: 'c1', parentRunId: 'run-1', rootRunId: 'run-1', depth: 1, toolNames: ['read_things'], status: 'completed', errorCode: null, totalTokens: 120, toolCalls: 1, startedAt: iso(-0.01), finishedAt: iso(-0.009), startedByMe: true,
    trace: { version: 1, droppedSteps: 0, stopReason: 'answered', uncertainty: [], steps: [{ step: 1, kind: 'tool', tool: 'read_things', argKeys: ['q'], outcome: 'ok', resultChars: 42 }, { step: 2, kind: 'answer', answerChars: 10 }] } },
  { childRunId: 'c2', parentRunId: 'run-1', rootRunId: 'run-1', depth: 1, toolNames: [], status: 'failed', errorCode: 'RUN_INTERRUPTED', totalTokens: null, toolCalls: null, startedAt: iso(-0.5), finishedAt: iso(-0.4), startedByMe: true,
    trace: { version: 1, droppedSteps: 0, stopReason: 'interrupted', uncertainty: ['steps_lost', 'no_answer'], steps: [] } },
  { childRunId: 'c3', parentRunId: 'run-0', rootRunId: 'run-0', depth: 1, toolNames: [], status: 'completed', errorCode: null, totalTokens: 5, toolCalls: 0, startedAt: iso(-3), finishedAt: iso(-2.9), startedByMe: false, trace: null },
  { childRunId: 'c4', parentRunId: 'run-1', rootRunId: 'run-1', depth: 1, toolNames: [], status: 'running', errorCode: null, totalTokens: null, toolCalls: null, startedAt: iso(-0.001), finishedAt: null, startedByMe: true },
  { childRunId: 'c5', parentRunId: 'run-1', rootRunId: 'run-1', depth: 1, toolNames: [], status: 'refused', errorCode: 'AI_DAILY_BUDGET_EXCEEDED', totalTokens: null, toolCalls: null, startedAt: iso(-0.002), finishedAt: iso(-0.002), startedByMe: true },
]

async function open(browser, role) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 } })
  const page = await ctx.newPage()
  const errors = []; page.on('pageerror', e => errors.push(e.message))
  const s = { role, delegations: DELEGATIONS, settings: { memoryEnabled: false, delegationEnabled: false }, calls: [], confirm: true,
    memories: [
      { id: 'p1', scope: { kind: 'user', userId: 'u-me' }, kind: 'fact', content: 'Owner of the weekly report is Ada', source: 'agent', status: 'pending', createdAt: iso(-1), expiresAt: iso(89), supersedesId: null },
      { id: 'a1', scope: { kind: 'org' }, kind: 'procedure', content: 'Reports go to finance on Fridays', source: 'user', status: 'active', createdAt: iso(-3), expiresAt: null, supersedesId: null },
      { id: 'a2', scope: { kind: 'user', userId: 'u-me' }, kind: 'preference', content: 'Keep summaries short', source: 'user', status: 'active', createdAt: iso(-2), expiresAt: iso(10), supersedesId: null },
      { id: 'd1', scope: { kind: 'user', userId: 'u-me' }, kind: 'fact', content: null, source: 'user', status: 'deleted', createdAt: iso(-9), expiresAt: null, supersedesId: null },
      // Defence in depth: rows the server should already have erased, but that still carry text here. The download must not repeat it.
      { id: 'd2', scope: { kind: 'user', userId: 'u-me' }, kind: 'fact', content: 'STALE-DELETED-TEXT', source: 'user', status: 'deleted', createdAt: iso(-8), expiresAt: null, supersedesId: null },
      { id: 'x1', scope: { kind: 'user', userId: 'u-me' }, kind: 'fact', content: 'STALE-EXPIRED-TEXT', source: 'user', status: 'active', createdAt: iso(-20), expiresAt: iso(-1), supersedesId: null },
    ] }
  await install(page, makeState({ role }))
  await page.route('**/api/v1/ai/delegation-runs', route => route.fulfill(ok({ delegations: s.delegations })))
  page.on('dialog', d => s.confirm ? d.accept() : d.dismiss())
  await page.route('**/api/v1/ai/memory**', async route => {
    const req = route.request(); const p = new URL(req.url()).pathname; const m = req.method()
    const body = req.postData() ? JSON.parse(req.postData()) : null
    s.calls.push({ p, m, body })
    if (p === '/api/v1/ai/memory' && m === 'GET') return route.fulfill(ok({ memories: s.memories }))
    if (p === '/api/v1/ai/memory' && m === 'POST') { s.memories.push({ id: 'n' + s.memories.length, scope: body.scope.kind === 'org' ? { kind: 'org' } : { kind: 'user', userId: 'u-me' }, kind: body.kind, content: body.content, source: 'user', status: 'active', createdAt: iso(0), expiresAt: null, supersedesId: null }); return route.fulfill(ok({})) }
    if (p === '/api/v1/ai/memory' && m === 'DELETE') {
      if (!body || body.confirm !== 'delete-my-private-notes') return route.fulfill(err(400, 'Confirm with { "confirm": "delete-my-private-notes" }'))
      let erased = 0
      for (const r of s.memories) if (r.scope.kind === 'user' && r.scope.userId === 'u-me' && r.status !== 'deleted') { r.content = null; r.status = 'deleted'; erased++ }
      return route.fulfill(ok({ deleted: true, erased }))
    }
    const id = p.split('/').pop(); const row = s.memories.find(r => r.id === id)
    if (m === 'PATCH' && body.action === 'approve') { row.status = 'active'; return route.fulfill(ok({})) }
    if (m === 'PATCH' && body.action === 'correct') { row.status = 'superseded'; s.memories.push({ ...row, id: 'c' + id, content: body.content, status: 'active', source: 'user' }); return route.fulfill(ok({})) }
    if (m === 'DELETE') { row.status = 'deleted'; row.content = null; return route.fulfill(ok({ deleted: true })) }
    return route.fulfill(err(404, 'nope'))
  })
  await page.route('**/api/v1/ai/agent-settings', async route => {
    const req = route.request(); s.calls.push({ p: 'settings', m: req.method(), body: req.postData() ? JSON.parse(req.postData()) : null })
    if (req.method() === 'PUT') { s.settings = JSON.parse(req.postData()); return route.fulfill(ok({ settings: s.settings })) }
    return route.fulfill(ok({ settings: s.settings }))
  })
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: /Agent Memory/ }).first().click({ timeout: 30000 })
  await page.getByRole('heading', { name: 'Agent Memory' }).waitFor({ timeout: 30000 })
  return { ctx, page, s, errors }
}


main('agent-memory', async ({ check }) => {
  const browser = await chromium.launch()
  {
    const { ctx, page, s, errors } = await open(browser, 'owner')
    await page.waitForSelector('text=Reports go to finance on Fridays')
    check('owner sees pending, active and history groups', await page.locator('text=Waiting for approval (1)').count() === 1 && await page.locator('text=Active notes (2)').count() === 1 && await page.locator('text=Show history (3)').count() === 1)
    check('agent suggestion is labelled and says it is not used yet', await page.locator('text=Suggested by an AI agent').count() === 1 && await page.locator('text=Not used by any run until you approve it').count() === 1)
    check('switches start off and owner can turn memory on', await page.getByRole('switch', { name: 'Agent memory' }).getAttribute('aria-checked') === 'false')
    await page.getByRole('switch', { name: 'Agent memory' }).click()
    await page.waitForTimeout(500)
    check('PUT carries both switches and the UI reflects it', JSON.stringify(s.calls.find(c => c.m === 'PUT')?.body) === '{"memoryEnabled":true,"delegationEnabled":false}' && await page.getByRole('switch', { name: 'Agent memory' }).getAttribute('aria-checked') === 'true')
    await page.getByRole('button', { name: 'Approve' }).click(); await page.waitForTimeout(500)
    check('approve sends the action and the item moves to active', s.calls.some(c => c.m === 'PATCH' && c.body.action === 'approve') && await page.locator('text=Active notes (3)').count() === 1)
    await page.getByLabel('Note').fill('Our fiscal year starts in April')
    await page.getByLabel('Who can use it').selectOption('org')
    await page.getByRole('button', { name: 'Save note' }).click(); await page.waitForTimeout(500)
    const post = s.calls.find(c => c.m === 'POST')
    check('add sends scope kind only (no user id, no source)', JSON.stringify(post?.body) === '{"scope":{"kind":"org"},"content":"Our fiscal year starts in April","kind":"fact"}', JSON.stringify(post?.body))
    check('form clears after saving', await page.getByLabel('Note').inputValue() === '')
    await page.getByRole('button', { name: 'Correct' }).first().click()
    await page.locator('textarea').last().fill('Reports go to finance on Mondays')
    await page.getByRole('button', { name: 'Save correction' }).click(); await page.waitForTimeout(500)
    check('correct sends the new text', s.calls.some(c => c.m === 'PATCH' && c.body.action === 'correct' && c.body.content === 'Reports go to finance on Mondays'))
    s.confirm = false
    const before = s.calls.filter(c => c.m === 'DELETE').length
    await page.getByRole('button', { name: 'Delete', exact: true }).first().click(); await page.waitForTimeout(300)
    check('cancelling the confirm sends no delete', s.calls.filter(c => c.m === 'DELETE').length === before)
    s.confirm = true
    await page.getByRole('button', { name: 'Delete', exact: true }).first().click(); await page.waitForTimeout(500)
    check('confirming sends the delete', s.calls.filter(c => c.m === 'DELETE').length === before + 1)
    await page.getByRole('button', { name: /Show history/ }).click()
    check('deleted history shows erased text, never old words', await page.locator('text=Text erased').count() >= 1)

    // Export (slice 41): the file holds what the person may read, and never the text of deleted notes.
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('memory-export').click()])
    const file = JSON.parse(require('fs').readFileSync(await download.path(), 'utf8'))
    check('download is named with the date and is JSON', /^agent-memory-\d{4}-\d{2}-\d{2}\.json$/.test(download.suggestedFilename()), download.suggestedFilename())
    check('download lists every note, oldest first', Array.isArray(file.notes) && file.notes.length >= 4 && file.notes.every((n, i, a) => i === 0 || Date.parse(a[i - 1].createdAt) <= Date.parse(n.createdAt)))
    check('download keeps active text and shows deleted notes without text', file.notes.some(n => n.text === 'Keep summaries short') && file.notes.filter(n => n.status === 'deleted').every(n => n.text === null))
    check('download never repeats text of a deleted or expired note, even one that still carried text', !JSON.stringify(file).includes('STALE-DELETED-TEXT') && !JSON.stringify(file).includes('STALE-EXPIRED-TEXT') && file.notes.find(n => n.id === 'x1')?.status === 'expired')
    // Delete all my private notes (slice 52): only the person's own private notes, behind a confirmation.
    const mine = s.memories.filter(r => r.scope.kind === 'user' && r.scope.userId === 'u-me' && r.status !== 'deleted').length
    const sharedBefore = s.memories.filter(r => r.scope.kind === 'org' && r.status === 'active').length
    const bulk = page.getByTestId('memory-delete-all-private')
    check('the bulk delete button shows how many private notes it would erase', mine > 0 && (await bulk.innerText()).includes(`(${mine})`), await bulk.innerText())
    s.confirm = false
    const bulkBefore = s.calls.filter(c => c.m === 'DELETE' && c.p === '/api/v1/ai/memory').length
    await bulk.click(); await page.waitForTimeout(300)
    check('cancelling the bulk confirm sends nothing', s.calls.filter(c => c.m === 'DELETE' && c.p === '/api/v1/ai/memory').length === bulkBefore)
    s.confirm = true
    let dialogText = ''
    page.once('dialog', d => { dialogText = d.message() })
    await bulk.click(); await page.waitForTimeout(600)
    check('the confirm says shared notes are not affected', /not affected/.test(dialogText) && dialogText.includes(String(mine)), dialogText)
    const bulkCalls = s.calls.filter(c => c.m === 'DELETE' && c.p === '/api/v1/ai/memory')
    check('confirming sends one delete with the explicit confirmation', bulkCalls.length === bulkBefore + 1 && bulkCalls[bulkCalls.length - 1].body.confirm === 'delete-my-private-notes')
    check('afterwards the button is gone and the organization note is still there', (await bulk.count()) === 0 && s.memories.filter(r => r.scope.kind === 'org' && r.status === 'active').length === sharedBefore && await page.getByText('Reports go to finance on Fridays').count() >= 1)
    // Sub-agent decision trail (slice 44) in the delegation history.
    const trails = page.getByTestId('child-trail')
    check('only finished sub-agents get a trail (running and refused ones get none)', (await trails.count()) === 2 && (await page.getByText('No decision trail was recorded for this sub-agent.').count()) === 1, `${await trails.count()} blocks`)
    await trails.nth(0).locator('summary').click()
    check('finished sub-agent: how it ended and its steps', await trails.nth(0).getByText('Finished with an answer').isVisible() && await trails.nth(0).getByText(/Called read_things · with q · worked/).isVisible())
    await trails.nth(1).locator('summary').click()
    check('interrupted sub-agent: says the process ended and steps were not recorded', await trails.nth(1).getByText(/process running it ended before it finished/).isVisible() && await trails.nth(1).getByText('What it did before it stopped was not recorded').isVisible())
    check('older sub-agent: says no trail was recorded, no crash', await page.getByText('No decision trail was recorded for this sub-agent.').isVisible())
    const hostileHtml = await trails.nth(0).innerHTML()
    check('trail is text only and says what is never stored', !hostileHtml.includes('<img') && await trails.nth(0).getByText(/Argument values, results and prompts are never stored/).isVisible())
    check('no page errors (owner)', errors.length === 0, errors.join(' | '))
    await ctx.close()
  }
  {
    const { ctx, page, errors } = await open(browser, 'member')
    await page.waitForSelector('text=Reports go to finance on Fridays')
    check('member sees switches but cannot change them', await page.getByRole('switch', { name: 'Agent memory' }).isDisabled() && await page.locator('text=Only owners and admins can change these').count() === 1)
    check('member cannot choose organization scope', await page.locator('#memory-scope option[value="org"]').count() === 0)
    const orgCard = page.locator('div.rounded-lg', { hasText: 'Reports go to finance on Fridays' })
    check('member has no manage buttons on an organization note', await orgCard.getByRole('button').count() === 0)
    check('no page errors (member)', errors.length === 0, errors.join(' | '))
    await ctx.close()
  }
  await browser.close()
})
