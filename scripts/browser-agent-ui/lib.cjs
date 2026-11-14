// Shared helpers for the agent UI browser checks. The REAL pages run in a real browser; only the HTTP API is
// replaced by an in-test mock (nothing here talks to Supabase, a model provider or the network).
const BASE = process.env.BROWSER_TEST_BASE_URL || 'http://localhost:3100'

const ok = data => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data }) })
const err = (status, error, extra = {}) => ({ status, contentType: 'application/json', body: JSON.stringify({ success: false, error, ...extra }) })

/** Signs the page in as a user of the given role and answers the calls every page makes on load. Anything else answers an empty list and is recorded in `state.unhandled`. */
async function install(page, state) {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    const p = url.pathname
    const m = route.request().method()
    if (p === '/api/auth') return route.fulfill(ok({ session: { access_token: 'mock-token' } }))
    if (p === '/api/v1/profile') return route.fulfill(ok({ id: 'u-me', email: 'me@example.com', display_name: 'Me Owner', role: state.role, org_id: 'org-1' }))
    if (p === '/api/v1/organizations/org-1') return route.fulfill(ok({ id: 'org-1', name: 'Demo Org', slug: 'demo', plan: 'free' }))
    if (p === '/api/v1/organizations/members') return route.fulfill(ok({ data: [] }))
    if (p === '/api/v1/projects') return route.fulfill(ok({ data: [{ id: 'p-1', name: 'Demo project', description: '', workflowCount: 0, updatedAt: '2026-11-06T10:00:00Z' }] }))
    if (p === '/api/v1/stats') return route.fulfill(ok({ totalWorkflows: 0, activeWorkflows: 0, totalExecutions: 0, successRate: 0, avgDuration: 0, recentExecutions: [], dailyStats: [] }))
    if (m === 'GET') { state.unhandled.push(`${m} ${p}`); return route.fulfill(ok({ data: [] })) }
    state.unhandled.push(`${m} ${p}`)
    return route.fulfill(ok({}))
  })
}
const makeState = (over = {}) => ({ role: 'owner', unhandled: [], ...over })

/** Prints PASS/FAIL lines and exits non-zero at the end if any check failed. */
function reporter(suite) {
  let failed = 0
  let total = 0
  return {
    check(name, pass, detail = '') {
      total += 1
      if (!pass) failed += 1
      console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
    },
    done() {
      console.log(failed ? `${suite}: ${failed} of ${total} FAILED` : `${suite}: all ${total} passed`)
      process.exit(failed ? 1 : 0)
    },
  }
}

/** Runs a spec; any thrown error (a missing element, a timeout) is a failure, never a silent pass. */
function main(suite, body) {
  const r = reporter(suite)
  Promise.resolve().then(() => body(r)).then(() => r.done()).catch(error => { console.log(`FAIL  ${suite} crashed  — ${String(error && error.message || error).split('\n')[0]}`); process.exit(1) })
}

module.exports = { BASE, ok, err, install, makeState, main }
