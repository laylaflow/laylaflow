// Agent playground: reviewing, executing and revoking agent action proposals, the "another owner
// or admin must do this" rules, and a hostile proposal. Real page, mocked API (the mock plays the server's side of
// the rules, so this proves what the page sends and shows, not that the real server enforces them).
const { chromium } = require('playwright')
const { BASE, ok, err, makeState, install, main } = require('./lib.cjs')

const iso = d => new Date(Date.now() + d * 86400000).toISOString()
const HASH = n => String(n).repeat(64).slice(0, 64)
const proposal = (id, over = {}) => ({
  id, requested_by: 'u-other', self_approved: false, project_id: 'p-1', run_id: 'run-1', integration_id: 'github', operation: 'create_issue',
  title: `Create issue ${id}`, summary: `Open an issue about ${id}`, action_preview: { owner: 'acme', repo: 'site', title: `Issue ${id}`, token: '[redacted]' },
  payload_sha256: HASH(id.length), status: 'pending', execution_status: 'not_started', execution_result_code: null, execution_attempted_at: null,
  expires_at: iso(2), created_at: iso(-0.1), execution_events: [], ...over,
})

async function open(browser, role, initial) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 1800 } })).newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const s = { pending: initial.pending ?? [], approved: initial.approved ?? [], cancelled: initial.cancelled ?? [], patches: [], executes: [], revokes: [], confirms: [], acceptConfirm: true, patchRefusal: null, executeRefusal: null, revokeRefusal: null }
  page.on('dialog', d => { s.confirms.push(d.message()); return s.acceptConfirm ? d.accept() : d.dismiss() })
  await install(page, makeState({ role }))
  await page.route('**/api/v1/mcp-servers', r => r.fulfill(ok([])))
  await page.route('**/api/v1/credentials**', r => r.fulfill(ok([])))
  await page.route('**/api/v1/ai/agent/runs', r => r.fulfill(ok([])))
  await page.route('**/api/v1/ai/agent/proposals**', async route => {
    const req = route.request()
    const url = new URL(req.url())
    const body = req.postData() ? JSON.parse(req.postData()) : null
    const idMatch = url.pathname.match(/^\/api\/v1\/ai\/agent\/proposals\/([^/]+)(\/execute|\/revoke)?$/)
    if (!idMatch && req.method() === 'GET') { const status = url.searchParams.get('status'); return route.fulfill(ok(status === 'approved' ? s.approved : status === 'cancelled' ? s.cancelled : s.pending)) }
    const id = decodeURIComponent(idMatch[1])
    if (idMatch[2] === '/revoke' && req.method() === 'POST') {
      s.revokes.push({ id, body })
      if (s.revokeRefusal) return route.fulfill(err(s.revokeRefusal.status, s.revokeRefusal.message))
      const row = s.approved.find(p => p.id === id)
      if (!row || row.execution_status !== 'not_started') return route.fulfill(err(400, 'Execution has already been claimed; revocation is no longer safe'))
      s.approved = s.approved.filter(p => p.id !== id)
      s.cancelled.push({ ...row, status: 'cancelled', execution_events: [...(row.execution_events || []), { id: 'revoked-' + id, event_type: 'revoked', payload_sha256: row.payload_sha256, result_code: 'PROPOSAL_REVOKED', duration_ms: null, created_at: new Date().toISOString() }] })
      return route.fulfill(ok({ status: 'cancelled', executionStarted: false, message: 'Approved proposal revoked. It can no longer be executed.' }))
    }
    if (idMatch[2] === '/execute' && req.method() === 'POST') {
      s.executes.push({ id, body })
      if (s.executeRefusal) return route.fulfill(err(s.executeRefusal.status, s.executeRefusal.message))
      const row = s.approved.find(p => p.id === id)
      row.execution_status = 'succeeded'; row.execution_result_code = 'OK'
      return route.fulfill(ok({ executionStatus: 'succeeded', message: 'The action was executed once.' }))
    }
    if (req.method() === 'PATCH') {
      s.patches.push({ id, body })
      if (s.patchRefusal && body.status === 'approved') return route.fulfill(err(s.patchRefusal.status, s.patchRefusal.message))
      const row = s.pending.find(p => p.id === id)
      s.pending = s.pending.filter(p => p.id !== id)
      if (body.status === 'approved') s.approved.push({ ...row, status: 'approved' })
      return route.fulfill(ok({ status: body.status, executionStarted: false, message: 'ok' }))
    }
    return route.fulfill(err(404, 'not found'))
  })
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: /^AI Agent/ }).first().click({ timeout: 30000 })
  await page.waitForSelector('text=Recent agent runs', { timeout: 30000 })
  return { page, s, errors }
}
const card = (page, title) => page.locator('div.rounded-lg.border', { hasText: title }).first()

main('agent-approvals', async ({ check }) => {
  const browser = await chromium.launch()

  {
    const { page, s, errors } = await open(browser, 'owner', { pending: [proposal('alpha'), proposal('beta')] })
    await page.getByText('Create issue alpha').waitFor({ timeout: 15000 })
    const alpha = card(page, 'Create issue alpha')
    check('pending: title, integration, operation and summary are shown', await alpha.getByText(/github · create_issue/).isVisible() && await alpha.getByText('Open an issue about alpha').isVisible())
    await alpha.locator('summary').click()
    check('pending: arguments are inspectable and show only the redacted preview', await alpha.getByText(/\[redacted\]/).isVisible())
    check('pending: no "own proposal" hint on someone else\'s proposal', await alpha.getByTestId('own-proposal-hint').count() === 0)
    await alpha.getByRole('button', { name: 'Approve' }).click()
    await page.getByText('Proposal approved. No external action was executed.').waitFor({ timeout: 10000 })
    check('approve sends the decision with the proposal\'s own hash, and nothing is executed', JSON.stringify(s.patches[0]) === JSON.stringify({ id: 'alpha', body: { status: 'approved', payloadSha256: HASH('alpha'.length) } }) && s.executes.length === 0, JSON.stringify(s.patches[0]))
    await page.getByText('execution: not_started').first().waitFor({ timeout: 10000 })
    check('approved: it moves to the approved list awaiting execution', await page.getByText('Create issue alpha').count() === 1 && await page.getByRole('button', { name: 'Execute once' }).isEnabled())
    await card(page, 'Create issue beta').getByRole('button', { name: 'Reject' }).click()
    await page.getByText('Proposal rejected.').waitFor({ timeout: 10000 })
    check('reject sends the rejection', s.patches[1]?.body.status === 'rejected' && s.patches[1]?.id === 'beta')
    check('no page errors (review)', errors.length === 0, errors.join(' | ').slice(0, 200))
    await page.context().close()
  }

  {
    const { page, s, errors } = await open(browser, 'owner', { pending: [proposal('mine', { requested_by: 'u-me' })] })
    await page.getByText('Create issue mine').waitFor({ timeout: 15000 })
    const mine = card(page, 'Create issue mine')
    check('own proposal: says another owner or admin must approve it, and that rejecting is still allowed', await mine.getByTestId('own-proposal-hint').isVisible() && await mine.getByTestId('own-proposal-hint').innerText().then(t => /Another owner or admin must approve it/.test(t) && /still reject it/.test(t)))
    s.patchRefusal = { status: 403, message: 'Your agent run proposed this action, so another owner or admin must approve it.' }
    await mine.getByRole('button', { name: 'Approve' }).click()
    await page.getByText(/another owner or admin must approve it\./).last().waitFor({ timeout: 10000 })
    check('own proposal: the server\'s refusal is shown and the proposal stays pending', await page.getByText('Create issue mine').count() >= 1 && s.pending.length === 1)
    await mine.getByRole('button', { name: 'Reject' }).click()
    await page.getByText('Proposal rejected.').waitFor({ timeout: 10000 })
    check('own proposal: rejecting still works', s.patches.at(-1)?.body.status === 'rejected')
    check('no page errors (own proposal)', errors.length === 0, errors.join(' | ').slice(0, 200))
    await page.context().close()
  }

  {
    const approved = [
      proposal('run-me', { status: 'approved', requested_by: 'u-other' }),
      proposal('own-exec', { status: 'approved', requested_by: 'u-me', self_approved: true }),
      proposal('done', { status: 'approved', execution_status: 'succeeded', execution_result_code: 'OK', execution_events: [
        { id: 'e1', event_type: 'claimed', payload_sha256: HASH(4), result_code: null, duration_ms: null, created_at: iso(-0.02) },
        { id: 'e2', event_type: 'succeeded', payload_sha256: HASH(4), result_code: 'OK', duration_ms: 812, created_at: iso(-0.019) }] }),
      proposal('late', { status: 'approved', expires_at: iso(-1) }),
    ]
    const { page, s, errors } = await open(browser, 'admin', { approved })
    await page.getByText('Create issue run-me').waitFor({ timeout: 15000 })
    const runMe = card(page, 'Create issue run-me')
    check('execute: the step is explicit and ambiguous outcomes are never retried', await page.getByText(/Execution is a separate, explicit step/).isVisible())
    s.acceptConfirm = false
    await runMe.getByRole('button', { name: 'Execute once' }).click(); await page.waitForTimeout(400)
    check('execute: cancelling the confirmation sends nothing', s.executes.length === 0 && s.confirms.length === 1 && /Execute once: Create issue run-me/.test(s.confirms[0]) && /will not retry automatically/.test(s.confirms[0]))
    s.acceptConfirm = true
    await runMe.getByRole('button', { name: 'Execute once' }).click()
    await page.getByText('The action was executed once.').waitFor({ timeout: 10000 })
    check('execute: confirming sends the proposal\'s hash once', s.executes.length === 1 && s.executes[0].id === 'run-me' && s.executes[0].body.payloadSha256 === approved[0].payload_sha256, JSON.stringify(s.executes))
    const own = card(page, 'Create issue own-exec')
    check('execute: the proposer is told another owner or admin must execute it', await own.getByTestId('own-execute-hint').isVisible())
    check('execute: a self-approved proposal says so', await own.getByTestId('self-approved-note').isVisible())
    s.executeRefusal = { status: 403, message: 'Your agent run proposed this action, so another owner or admin must execute it.' }
    await own.getByRole('button', { name: 'Execute once' }).click()
    await page.getByText(/another owner or admin must execute it\./).last().waitFor({ timeout: 10000 })
    check('execute: the server\'s refusal is shown to the person', s.executes.length === 2 && s.executes[1].id === 'own-exec')
    const done = card(page, 'Create issue done')
    check('execute: an already executed proposal cannot be executed again', await done.getByRole('button', { name: 'Execute once' }).isDisabled())
    check('execute: an expired proposal cannot be executed', await card(page, 'Create issue late').getByRole('button', { name: 'Execute once' }).isDisabled())
    await done.locator('summary').click()
    check('execute: the audit timeline lists each event and says only metadata is stored', await done.getByText('Execution audit timeline (2)').isVisible() && await done.getByText(/succeeded · .* · OK · 812 ms/).isVisible() && await done.getByText(/Metadata only; no arguments or provider response bodies are stored/).isVisible())
    check('no page errors (execute)', errors.length === 0, errors.join(' | ').slice(0, 200))
    await page.context().close()
  }

  {
    const approved = [
      proposal('revoke-me', { status: 'approved' }),
      proposal('claimed', { status: 'approved', execution_status: 'running' }),
    ]
    const { page, s, errors } = await open(browser, 'owner', { approved })
    await page.getByText('Create issue revoke-me').waitFor({ timeout: 15000 })
    const row = card(page, 'Create issue revoke-me')
    check('revoke: approved unclaimed proposals expose an explicit revoke action', await row.getByRole('button', { name: 'Revoke approval' }).isEnabled())
    const claimed = card(page, 'Create issue claimed')
    check('revoke: a proposal whose execution is already claimed cannot be revoked in the UI', await claimed.getByRole('button', { name: 'Revoke approval' }).isDisabled())
    s.acceptConfirm = false
    await row.getByRole('button', { name: 'Revoke approval' }).click(); await page.waitForTimeout(300)
    check('revoke: dismissing confirmation sends no request', s.revokes.length === 0 && s.confirms.length === 1 && /Revoke approval/.test(s.confirms[0]))
    s.acceptConfirm = true
    await row.getByRole('button', { name: 'Revoke approval' }).click()
    await page.getByText('Approved proposal revoked. It can no longer be executed.').waitFor({ timeout: 10000 })
    check('revoke: sends proposal id and immutable payload hash', s.revokes.length === 1 && s.revokes[0].id === 'revoke-me' && s.revokes[0].body.payloadSha256 === approved[0].payload_sha256)
    check('revoke: removed from executable approvals and retained in revoked history', await page.getByText('Create issue revoke-me').count() === 1 && await page.getByText('Revoked action proposals').isVisible() && await page.getByText(/revoked · .* · PROPOSAL_REVOKED/).isVisible())
    check('no page errors (revoke)', errors.length === 0, errors.join(' | ').slice(0, 200))
    await page.context().close()
  }

  {
    const { page, s, errors } = await open(browser, 'admin', { approved: [proposal('revoke-race', { status: 'approved' })] })
    s.revokeRefusal = { status: 400, message: 'Execution has already been claimed; revocation is no longer safe' }
    const row = card(page, 'Create issue revoke-race')
    await row.getByRole('button', { name: 'Revoke approval' }).click()
    await page.getByText(/Execution has already been claimed/).last().waitFor({ timeout: 10000 })
    check('revoke: server-side claim race refusal is shown and approval remains visible', s.revokes.length === 1 && await page.getByText('Create issue revoke-race').count() >= 1)
    check('no page errors (revoke race)', errors.length === 0, errors.join(' | ').slice(0, 200))
    await page.context().close()
  }
  {
    const hostile = proposal('evil', { title: '<img src=x onerror=window.__pwned=1> Create issue evil', summary: '<script>window.__pwned=1</script>Open an issue', action_preview: { note: '<img src=x onerror=window.__pwned=2>' } })
    const { page, errors } = await open(browser, 'owner', { pending: [hostile] })
    await page.getByText(/Create issue evil/).waitFor({ timeout: 15000 })
    const row = page.locator('div.rounded-lg.border', { hasText: 'Create issue evil' }).first()
    await row.locator('summary').click()
    const html = await row.innerHTML()
    check('hostile proposal: shown as text, no element is created from it', !html.includes('<img') && await row.locator('img').count() === 0 && await row.locator('script').count() === 0)
    check('hostile proposal: nothing in it ran', (await page.evaluate(() => window.__pwned)) === undefined)
    check('no page errors (hostile)', errors.length === 0, errors.join(' | ').slice(0, 200))
    await page.context().close()
  }

  {
    const { page, s } = await open(browser, 'member', { pending: [proposal('hidden')] })
    await page.waitForTimeout(1500)
    check('a member sees no proposal cards and the page never asks for proposals', await page.getByText('Pending agent action proposals').count() === 0 && await page.getByText('Approved action proposals').count() === 0 && await page.getByText('Revoked action proposals').count() === 0 && s.patches.length === 0 && s.revokes.length === 0)
    await page.context().close()
  }
  await browser.close()
})
