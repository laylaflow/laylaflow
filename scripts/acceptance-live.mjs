#!/usr/bin/env node
/**
 * Live acceptance runner for the scenarios that can be driven over HTTP.
 *
 *   ACCEPT_BASE_URL=https://laylaflow.onrender.com \
 *   ACCEPT_A_EMAIL=... ACCEPT_A_PASSWORD=... \
 *   ACCEPT_B_EMAIL=... ACCEPT_B_PASSWORD=... \
 *   [ACCEPT_SUPABASE_URL=... ACCEPT_SUPABASE_ANON_KEY=...] \
 *   node scripts/acceptance-live.mjs [C|F|B|all]
 *
 * A and B are two accounts in two DIFFERENT organizations, both owners, on a throwaway setup.
 * Scenarios it runs:  C (isolation), F (knowledge),  B-check (verifies a recovery you provoked by hand).
 * Scenarios it cannot run for you (A, D, E, G, H and the worker kill in B) are in docs/ACCEPTANCE_RUNBOOK.md.
 * Every check prints PASS, FAIL or BLOCKED, and a JSON record is written to acceptance-result.json.
 * BLOCKED means the check could not be performed (for example no embedding key), never a pass.
 * Secrets come only from the environment and are never printed.
 */
import { writeFileSync } from 'node:fs'

const base = (process.env.ACCEPT_BASE_URL || '').replace(/\/$/, '')
const creds = {
  A: [process.env.ACCEPT_A_EMAIL, process.env.ACCEPT_A_PASSWORD],
  B: [process.env.ACCEPT_B_EMAIL, process.env.ACCEPT_B_PASSWORD],
}
if (!base || creds.A.some(v => !v) || creds.B.some(v => !v)) {
  console.error('Set ACCEPT_BASE_URL, ACCEPT_A_EMAIL, ACCEPT_A_PASSWORD, ACCEPT_B_EMAIL, ACCEPT_B_PASSWORD.')
  process.exit(2)
}
const which = (process.argv[2] || 'all').toUpperCase()
const wait = ms => new Promise(r => setTimeout(r, ms))
const results = []
const cleanups = []

function record(scenario, check, status, detail = '') {
  results.push({ scenario, check, status, detail })
  console.log(`${status.padEnd(7)} ${scenario}  ${check}${detail ? `  (${detail})` : ''}`)
}

async function call(token, path, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = await response.json().catch(() => null)
  return { status: response.status, json }
}

async function login([email, password]) {
  const { status, json } = await call(null, '/api/auth', { method: 'POST', body: { email, password } })
  const token = json?.data?.session?.access_token
  if (status !== 200 || !token) throw new Error(`sign-in failed with ${status} (multi-factor accounts cannot be used here)`)
  return token
}

async function firstProject(token, label) {
  const list = await call(token, '/api/v1/projects?pageSize=1')
  let id = list.json?.data?.data?.[0]?.id
  if (!id) {
    const made = await call(token, '/api/v1/projects', { method: 'POST', body: { name: `Acceptance ${label} ${Date.now()}` } })
    id = made.json?.data?.id
    if (id) cleanups.push(() => call(token, `/api/v1/projects/${id}`, { method: 'DELETE' }))
  }
  if (!id) throw new Error(`no project for ${label}`)
  return id
}

const denied = status => status === 401 || status === 403 || status === 404

// ---------------------------------------------------------------- C: isolation
async function scenarioC(tokA, tokB, projA) {
  const wf = await call(tokA, '/api/v1/workflows', { method: 'POST', body: { projectId: projA, name: `Isolation ${Date.now()}` } })
  const wfId = wf.json?.data?.id
  if (!wfId) return record('C', 'create organization A workflow', 'BLOCKED', `status ${wf.status}`)
  cleanups.push(() => call(tokA, `/api/v1/workflows/${wfId}`, { method: 'DELETE' }))
  record('C', 'create organization A workflow', 'PASS')

  const attacks = [
    ['B reads A workflow', () => call(tokB, `/api/v1/workflows/${wfId}`)],
    ['B edits A workflow', () => call(tokB, `/api/v1/workflows/${wfId}`, { method: 'PUT', body: { name: 'hijacked' } })],
    ['B runs A workflow', () => call(tokB, `/api/v1/workflows/${wfId}/execute`, { method: 'POST', headers: { 'Idempotency-Key': `iso-${Date.now()}` }, body: { triggerType: 'api', triggerData: {} } })],
    ['B deletes A workflow', () => call(tokB, `/api/v1/workflows/${wfId}`, { method: 'DELETE' })],
    ['B lists credentials of A project', () => call(tokB, `/api/v1/credentials?projectId=${projA}`)],
    ['B lists A knowledge by project', () => call(tokB, `/api/v1/knowledge-base?projectId=${projA}`)],
    ['B queries A knowledge (AI context leak)', () => call(tokB, '/api/v1/ai/rag/query', { method: 'POST', body: { projectId: projA, query: 'anything' } })],
  ]
  for (const [name, run] of attacks) {
    const { status, json } = await run()
    // A list endpoint may legitimately answer 200 with an empty page; anything with A data is a failure.
    const leaked = status === 200 && JSON.stringify(json).includes(projA) && !/"data":\s*\[\]|"total":\s*0/.test(JSON.stringify(json))
    if (denied(status) || (status === 200 && !leaked)) record('C', name, 'PASS', `status ${status}`)
    else record('C', name, 'FAIL', `status ${status}`)
  }
  const still = await call(tokA, `/api/v1/workflows/${wfId}`)
  record('C', 'A workflow unchanged after the attacks', still.json?.data?.name?.startsWith('Isolation') ? 'PASS' : 'FAIL')

  const url = process.env.ACCEPT_SUPABASE_URL, anon = process.env.ACCEPT_SUPABASE_ANON_KEY
  if (!url || !anon) return record('C', 'direct database access as B', 'BLOCKED', 'set ACCEPT_SUPABASE_URL and ACCEPT_SUPABASE_ANON_KEY')
  for (const table of ['workflows', 'credentials', 'knowledge_base', 'executions', 'human_approvals']) {
    const r = await fetch(`${url}/rest/v1/${table}?select=id&limit=5`, { headers: { apikey: anon, Authorization: `Bearer ${tokB}` } })
    const rows = r.ok ? await r.json().catch(() => null) : null
    const ids = Array.isArray(rows) ? rows.length : 0
    record('C', `direct database read of ${table} as B`, !r.ok || ids === 0 ? 'PASS' : 'FAIL', r.ok ? `${ids} row(s) visible` : `status ${r.status}`)
  }
  record('C', 'denials appear in the audit log', 'BLOCKED', 'check Settings, Audit log by hand: see runbook step C7')
}

// ---------------------------------------------------------------- F: knowledge
async function scenarioF(tokA, tokB, projA) {
  const marker = `ZEBRA-${Date.now().toString(36).toUpperCase()}`
  const text = `Refund policy. Customers may return any product within 31 days. Our internal reference code is ${marker}.\n\nShipping takes 4 business days.`
  const up = await call(tokA, '/api/v1/knowledge-base', { method: 'POST', body: { projectId: projA, source: 'text', sourcePath: `acceptance-${marker}.txt`, content: text } })
  const docId = (Array.isArray(up.json?.data) ? up.json.data[0]?.document_id : up.json?.data?.document_id) || null
  if (up.status >= 400 || !docId) return record('F', 'upload a document and embed it', up.status >= 500 || up.status === 503 ? 'BLOCKED' : 'FAIL', `status ${up.status} ${String(up.json?.error || '').slice(0, 120)}`)
  record('F', 'upload a document and embed it', 'PASS')

  const ask = tok => call(tok, '/api/v1/ai/rag/query', { method: 'POST', body: { projectId: projA, query: `What is the internal reference code in the refund policy?`, topK: 5 } })
  let found = null
  for (let i = 0; i < 6 && !found; i += 1) {
    const r = await ask(tokA)
    if (r.status !== 200) return record('F', 'search returns the passage', 'BLOCKED', `status ${r.status}: ${String(r.json?.error || '').slice(0, 120)}`)
    if (JSON.stringify(r.json).includes(marker)) found = r
    else await wait(2000)
  }
  record('F', 'search returns the passage', found ? 'PASS' : 'FAIL')
  record('F', 'answer names its source', found && JSON.stringify(found.json).includes(`acceptance-${marker}`) ? 'PASS' : 'FAIL', 'source file name must appear in the response')

  const cross = await ask(tokB)
  record('F', 'other organization cannot search it', denied(cross.status) || !JSON.stringify(cross.json).includes(marker) ? 'PASS' : 'FAIL', `status ${cross.status}`)

  const list = await call(tokA, `/api/v1/knowledge-base?projectId=${projA}&search=${marker}`)
  const itemId = list.json?.data?.data?.find(d => d.document_id === docId)?.id
  const del = itemId ? await call(tokA, `/api/v1/knowledge-base/${itemId}`, { method: 'DELETE' }) : { status: 0 }
  record('F', 'delete the document', del.status === 200 ? 'PASS' : 'FAIL', `status ${del.status}`)
  const after = await ask(tokA)
  record('F', 'deleted text is no longer retrievable', after.status === 200 && !JSON.stringify(after.json).includes(marker) ? 'PASS' : 'FAIL', `status ${after.status}`)
}

// ---------------------------------------------------------------- B-check: recovery you provoked
async function scenarioB(tokA) {
  const id = process.env.ACCEPT_B_EXECUTION_ID
  if (!id) return record('B', 'verify recovered execution', 'BLOCKED', 'kill the worker per the runbook, then set ACCEPT_B_EXECUTION_ID')
  let status = 'pending'
  for (let i = 0; i < 90 && !['completed', 'failed', 'timeout', 'cancelled'].includes(status); i += 1) {
    status = (await call(tokA, `/api/v1/executions/${id}`)).json?.data?.status || status
    if (!['completed', 'failed', 'timeout', 'cancelled'].includes(status)) await wait(2000)
  }
  record('B', 'execution reaches a final state after the worker died', status === 'completed' ? 'PASS' : 'FAIL', `status ${status}`)
  const logs = await call(tokA, `/api/v1/executions/${id}/logs`)
  const rows = logs.json?.data?.data || []
  const counts = {}
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row.status === 'success') counts[row.node_id] = (counts[row.node_id] || 0) + 1
  }
  const repeats = Object.entries(counts).filter(([, n]) => n > 1).map(([k]) => k)
  record('B', 'no completed step ran twice', Array.isArray(rows) && rows.length ? (repeats.length ? 'FAIL' : 'PASS') : 'BLOCKED', repeats.length ? `repeated: ${repeats.join(', ')}` : `${rows.length} log row(s)`)
}

try {
  const [tokA, tokB] = await Promise.all([login(creds.A), login(creds.B)])
  const projA = await firstProject(tokA, 'A')
  if (which === 'C' || which === 'ALL') await scenarioC(tokA, tokB, projA)
  if (which === 'F' || which === 'ALL') await scenarioF(tokA, tokB, projA)
  if (which === 'B' || which === 'ALL') await scenarioB(tokA)
} catch (error) {
  record('setup', 'sign in and prepare', 'FAIL', error instanceof Error ? error.message : String(error))
} finally {
  for (const run of cleanups.reverse()) await run().catch(() => {})
  const summary = { at: new Date().toISOString(), base, results }
  writeFileSync('acceptance-result.json', JSON.stringify(summary, null, 2))
  const n = s => results.filter(r => r.status === s).length
  console.log(`\n${n('PASS')} PASS, ${n('FAIL')} FAIL, ${n('BLOCKED')} BLOCKED. Record written to acceptance-result.json`)
  if (n('FAIL') > 0 || results.some(r => r.scenario === 'setup')) process.exitCode = 1
}
