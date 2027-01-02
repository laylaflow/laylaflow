// A child script that never exits would hold the whole job until the CI timeout, so each one is killed after 120s.
const killChildOnTimeout = (child, label, reject) => {
  const timer = setTimeout(() => {
    child.kill('SIGKILL')
    reject(new Error(`${label} child process did not exit within 120s`))
  }, 120_000)
  child.once('close', () => clearTimeout(timer))
}

import { createClient } from '@supabase/supabase-js'
import crypto from 'node:crypto'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { stopProcessTree } from './worker-process-tree.mjs'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const baseUrl = process.env.E2E_BASE_URL || process.env.NEXT_PUBLIC_APP_URL
const email = process.env.E2E_EMAIL
const password = process.env.E2E_PASSWORD
const secondEmail = process.env.E2E_SECOND_EMAIL
const secondPassword = process.env.E2E_SECOND_PASSWORD
const supabaseUrl = process.env.E2E_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const supabaseAnonKey = process.env.E2E_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const localBootstrap = process.env.E2E_LOCAL_BOOTSTRAP === '1'
const serviceRoleKey = process.env.E2E_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
if (!baseUrl || !email || !password || !secondEmail || !secondPassword || !supabaseUrl || !supabaseAnonKey || (localBootstrap && !serviceRoleKey)) {
  console.error('E2E requires E2E_BASE_URL, E2E_EMAIL, E2E_PASSWORD, E2E_SECOND_EMAIL, E2E_SECOND_PASSWORD, E2E_SUPABASE_URL and E2E_SUPABASE_ANON_KEY')
  process.exit(2)
}
const root = baseUrl.replace(/\/$/, '')
let accessToken = null
let createdProjectId = null
let workflowId = null
const workflowIds = []
const customConnectorIds = []
const credentialIds = []
let secondUser = null
let localAdmin = null
let localOrgId = null
let fakeLlmServer = null
let fakeLlmCalls = 0
let fakeLlmReservationChecks = 0
let fakeLlmCallsWithoutReservation = 0


async function request(path, options = {}) {
  const { token, expectedStatus, ...fetchOptions } = options
  const headers = { 'Content-Type': 'application/json', ...(fetchOptions.headers || {}) }
  const bearer = token || accessToken
  if (bearer) headers.Authorization = `Bearer ${bearer}`
  const response = await fetch(`${root}${path}`, { ...fetchOptions, headers })
  const body = await response.json().catch(() => null)
  if (!response.ok && response.status !== expectedStatus) throw new Error(`${fetchOptions.method || 'GET'} ${path} -> ${response.status}: ${JSON.stringify(body)}`)
  return body
}

async function login(userEmail, userPassword) {
  const result = await request('/api/auth', { method: 'POST', body: JSON.stringify({ email: userEmail, password: userPassword }) })
  const session = result?.data?.session
  const user = result?.data?.user
  if (!session?.access_token || !user?.id) throw new Error(`Login did not return a complete authenticated user for ${userEmail}`)
  return { token: session.access_token, user }
}

async function bootstrapLocalUsers() {
  const registration = await request('/api/auth', {
    method: 'POST',
    body: JSON.stringify({ action: 'register', email, password, orgName: `LaylaFlow Local E2E ${Date.now()}` }),
  })
  if (!registration?.data?.user?.id) throw new Error('Local E2E owner registration did not create an authenticated user')

  const owner = await login(email, password)
  accessToken = owner.token
  await request('/api/v1/organizations/members', {
    method: 'POST',
    token: owner.token,
    body: JSON.stringify({ email: secondEmail, role: 'member' }),
  })

  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } })
  localAdmin = admin
  const { data: ownerProfile, error: ownerProfileError } = await admin.from('profiles').select('org_id').eq('id', owner.user.id).single()
  if (ownerProfileError || !ownerProfile?.org_id) throw new Error('Local E2E owner profile has no organization')
  localOrgId = String(ownerProfile.org_id)
  // Lift the plan BEFORE the first execution runs. The queue's per-org
  // concurrency ceiling is cached for 60 seconds per worker, so a late lift
  // leaves Free's ceiling of 3 cached while the nested-tree section needs up
  // to 8 simultaneous running executions — the two trees deadlock (roots +
  // first children fill all 3 slots; their pending children can never claim
  // until a parent finishes, which requires those children). Lifting here
  // means the first claim caches the unlimited ceiling. Free-plan limits
  // stay covered by the plan-limits unit tests, not the runtime job.
  const { error: planLiftError } = await admin.from('organizations')
    .update({ plan: 'enterprise' })
    .eq('id', String(ownerProfile.org_id))
  if (planLiftError) throw new Error(`Could not lift the plan for the runtime suite: ${planLiftError.message}`)
  let invitedUser = null
  for (let page = 1; page <= 10 && !invitedUser; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 100 })
    if (error) throw new Error(`Could not inspect local invited test user: ${error.message}`)
    invitedUser = data.users.find(user => user.email?.toLowerCase() === secondEmail.toLowerCase()) || null
    if (data.users.length < 100) break
  }
  if (!invitedUser) throw new Error('Local E2E invitation did not create the second auth user')
  const { error: passwordError } = await admin.auth.admin.updateUserById(invitedUser.id, {
    password: secondPassword,
    email_confirm: true,
  })
  if (passwordError) throw new Error(`Could not activate local invited test user: ${passwordError.message}`)
  return { owner, secondUserId: invitedUser.id }
}

async function startFakeLocalLlm() {
  if (!localBootstrap) return
  fakeLlmServer = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    if (req.method !== 'POST') {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Not found' } }))
      return
    }
    fakeLlmCalls += 1
    // Inspect the durable budget ledger at the instant the provider receives
    // the request. This proves reservation-before-outbound ordering rather
    // than merely observing a reservation after the call has finished.
    if (localAdmin && localOrgId) {
      fakeLlmReservationChecks += 1
      const { count, error: reservationCheckError } = await localAdmin.from('ai_budget_reservations')
        .select('run_id', { count: 'exact', head: true })
        .eq('org_id', localOrgId)
        .eq('status', 'reserved')
      if (reservationCheckError || !count) fakeLlmCallsWithoutReservation += 1
    }
    const requestId = `phase1-local-provider-${fakeLlmCalls}`
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('x-request-id', requestId)
    let requestBody = {}
    try { requestBody = JSON.parse(raw) } catch {}
    if (req.url === '/v1/embeddings') {
      if (String(requestBody.input || '').includes('provider-error')) {
        res.writeHead(503)
        res.end(JSON.stringify({ error: { message: 'Instrumented embedding provider unavailable' } }))
        return
      }
      res.writeHead(200)
      res.end(JSON.stringify({
        id: requestId,
        data: [{ embedding: Array.from({ length: 1536 }, (_, index) => index === 0 ? 1 : 0) }],
        usage: { prompt_tokens: 10, total_tokens: 10 },
      }))
      return
    }
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(404)
      res.end(JSON.stringify({ error: { message: 'Not found' } }))
      return
    }
    const userText = Array.isArray(requestBody.messages)
      ? requestBody.messages.map(message => String(message.content || '')).join(' ')
      : ''
    if (userText.includes('provider-error')) {
      res.writeHead(503)
      res.end(JSON.stringify({ error: { message: 'Instrumented provider unavailable' } }))
      return
    }
    if (userText.includes('slow-provider')) {
      // The cancellation fixture must outlast the worker's 10s heartbeat, the
      // only point where a cross-process cancel aborts an in-flight request.
      const delayMs = userText.includes('cancellation verification') ? 30000 : 6000
      await new Promise(resolve => {
        const timer = setTimeout(resolve, delayMs)
        req.once('close', () => { clearTimeout(timer); resolve() })
      })
      if (res.destroyed) return
    }
    let content = 'Local instrumented provider response.'
    if (userText.includes('Return only the JSON workflow definition')) {
      content = JSON.stringify({ nodes: [{ id: 'manual-start', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} }], edges: [], variables: [] })
    } else if (userText.includes('Diagnose this execution')) {
      content = JSON.stringify({ summary: 'Instrumented diagnosis', likelyCause: 'No failing step', confidence: 'high', findings: [], suggestedFixes: [], safeToRetry: false })
    } else if (userText.includes('Explain this workflow')) {
      content = 'This instrumented workflow starts with a trigger and has no configured actions.'
    }
    res.writeHead(200)
    res.end(JSON.stringify({
      id: requestId,
      choices: [{ message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }))
  })
  await new Promise((resolve, reject) => {
    fakeLlmServer.once('error', reject)
    fakeLlmServer.listen(4010, '127.0.0.1', resolve)
  })
}

async function verifyLocalAiBudgetRuntime(primary, projectId, workflowId, executionId, createActiveWorkflow) {
  if (!localBootstrap || !localAdmin || !localOrgId) return
  await startFakeLocalLlm()

  const latestReservation = async prefix => {
    const { data, error } = await localAdmin.from('ai_budget_reservations')
      .select('run_id,status,actual_tokens,reserved_tokens,input_tokens,output_tokens,provider_request_ids,provider,model,created_at')
      .eq('org_id', localOrgId)
      .like('run_id', `${prefix}:%`)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error || !data) throw new Error(`No AI budget reservation was persisted for ${prefix}`)
    return data
  }
  const assertCompletedReservation = async (prefix, minimumRequests = 1) => {
    const reservation = await latestReservation(prefix)
    if (reservation.status !== 'completed' || Number(reservation.actual_tokens) <= 0
      || reservation.provider !== 'local' || !Array.isArray(reservation.provider_request_ids)
      || reservation.provider_request_ids.length < minimumRequests
      || !reservation.provider_request_ids.every(id => String(id).startsWith('phase1-local-provider-'))) {
      throw new Error(`Instrumented ${prefix} route did not finalize usage and provider request attribution`)
    }
    return reservation
  }
  const assertFailedReservation = async prefix => {
    const reservation = await latestReservation(prefix)
    if (reservation.status !== 'failed' || Number(reservation.reserved_tokens) <= 0
      || reservation.actual_tokens !== null) {
      throw new Error(`Ambiguous ${prefix} provider failure did not retain its full conservative reservation`)
    }
    return reservation
  }

  const verifyPricingProfileRuntime = async () => {
    const now = Date.now()
    const effectiveFrom = new Date(now - 60_000).toISOString()
    const profileId = `phase1-runtime-${now}`
    const profileResponse = await request('/api/v1/ai/governance/pricing-profiles', {
      token: primary.token,
      method: 'POST',
      body: JSON.stringify({
        profileId,
        version: 'v1',
        provider: 'openai',
        model: 'gpt-4o-mini',
        region: 'us-east-1',
        tier: 'batch',
        rateType: 'negotiated',
        effectiveFrom,
        rates: { inputUsdPerMillion: 1, outputUsdPerMillion: 2, cachedInputUsdPerMillion: 0.5 },
      }),
    })
    if (!profileResponse?.success || profileResponse?.data?.profile?.profile_id !== profileId) {
      throw new Error('Owner could not create an organization-scoped pricing profile through the API')
    }

    const overlappingProfile = await request('/api/v1/ai/governance/pricing-profiles', {
      token: primary.token,
      expectedStatus: 400,
      method: 'POST',
      body: JSON.stringify({
        profileId: profileId + '-overlap',
        version: 'v1',
        provider: 'openai',
        model: 'gpt-4o-mini',
        region: 'us-east-1',
        tier: 'batch',
        rateType: 'negotiated',
        effectiveFrom: new Date(now + 60_000).toISOString(),
        rates: { inputUsdPerMillion: 0.9, outputUsdPerMillion: 1.9 },
      }),
    })
    if (overlappingProfile?.success !== false
      || !String(overlappingProfile?.error ?? '').toLowerCase().includes('overlap')) {
      throw new Error('Pricing profile API accepted or failed to explain an overlapping effective period')
    }

    const { data: selected, error: selectedError } = await localAdmin.rpc('get_ai_pricing_profile', {
      p_org_id: localOrgId,
      p_provider: 'openai',
      p_model: 'gpt-4o-mini',
      p_region: 'us-east-1',
      p_tier: 'batch',
      p_rate_type: 'negotiated',
      p_at: effectiveFrom,
    })
    const selectedProfile = Array.isArray(selected) ? selected[0] : selected
    if (selectedError || selectedProfile?.profile_id !== profileId || selectedProfile?.profile_version !== 'v1'
      || selectedProfile?.scope_required === true || Number(selectedProfile?.rates?.inputUsdPerMillion) !== 1) {
      throw new Error('Effective-dated pricing profile RPC did not select the exact regional negotiated profile')
    }

    const { data: missingScope, error: missingScopeError } = await localAdmin.rpc('get_ai_pricing_profile', {
      p_org_id: localOrgId,
      p_provider: 'openai',
      p_model: 'gpt-4o-mini',
      p_region: null,
      p_tier: null,
      p_rate_type: null,
      p_at: effectiveFrom,
    })
    const missingProfile = Array.isArray(missingScope) ? missingScope[0] : missingScope
    if (missingScopeError || missingProfile?.scope_required !== true) {
      throw new Error('Pricing profile lookup did not fail closed when required billing scope was omitted')
    }

    const settlementTest = spawn('bun', ['run', 'scripts/test-ai-budget-settlement-runtime.ts'], {
      cwd: process.cwd(),
      env: { ...process.env, E2E_TEST_ORG_ID: localOrgId, E2E_TEST_PRICING_PROFILE_ID: profileId },
      stdio: 'inherit',
    })
    await new Promise((resolve, reject) => {
      settlementTest.once('error', reject)
      settlementTest.once('close', (code, signal) => {
        if (code === 0) resolve()
        else reject(new Error('Scoped budget settlement runtime test exited with ' + (code ?? signal)))
      })
    })
  }

  const verifyInvoiceImportRuntime = async reservation => {
    const requestId = Array.isArray(reservation.provider_request_ids) ? reservation.provider_request_ids[0] : null
    if (!requestId || !reservation.created_at) throw new Error('Completed local provider reservation is missing request-level attribution')
    const start = new Date(new Date(reservation.created_at).getTime() - 60_000).toISOString()
    const end = new Date(new Date(reservation.created_at).getTime() + 60_000).toISOString()
    const invoiceId = `phase1-runtime-invoice-${Date.now()}`
    const csv = [
      'provider,invoice_id,line_item_id,period_start,period_end,currency,amount_usd,request_id,billing_category,description',
      `local,${invoiceId},request-line-1,${start},${end},USD,0.000015,${requestId},usage,Instrumented local provider invoice fixture`,
    ].join('\n')
    const imported = await request('/api/v1/ai/governance/invoices', {
      token: primary.token,
      method: 'POST',
      body: JSON.stringify({ format: 'normalized_csv', csv, expectedExportTotalUsd: '0.000015' }),
    })
    if (!imported?.success || imported?.data?.importedCount !== 1 || imported?.data?.exportTotalCheck?.matches !== true) {
      throw new Error('Normalized provider invoice API did not import and validate the instrumented invoice fixture')
    }
    const summary = await request('/api/v1/ai/governance/invoices', { token: primary.token })
    const row = summary?.data?.rows?.find(item => item.provider === 'local'
      && Date.parse(item.periodStart) === Date.parse(start)
      && Date.parse(item.periodEnd) === Date.parse(end))
    if (!row || Number(row.matchedRequestLines) !== 1 || Number(row.unmatchedRequestLines) !== 0
      || Number(row.ambiguousRequestLines) !== 0 || String(row.matchedActualMicrousd) !== '15') {
      throw new Error('Request-level invoice reconciliation did not match the imported line to its exact provider request')
    }

    const importAndAssertAggregate = async (body, provider, periodStart, periodEnd, label) => {
      const result = await request('/api/v1/ai/governance/invoices', {
        token: primary.token,
        method: 'POST',
        body: JSON.stringify({ ...body, expectedExportTotalUsd: '0.000015' }),
      })
      if (!result?.success || result?.data?.importedCount !== 1 || result?.data?.exportTotalCheck?.matches !== true) {
        throw new Error(label + ' native invoice import did not pass its independently supplied export-total check')
      }
      const reconciliation = await request('/api/v1/ai/governance/invoices', { token: primary.token })
      const aggregate = reconciliation?.data?.rows?.find(item => item.provider === provider
        && Date.parse(item.periodStart) === Date.parse(periodStart)
        && Date.parse(item.periodEnd) === Date.parse(periodEnd))
      if (!aggregate || String(aggregate.unallocatedActualMicrousd) !== '15'
        || String(aggregate.unmatchedActualMicrousd) !== '15'
        || Number(aggregate.matchedRequestLines) !== 0) {
        throw new Error(label + ' aggregate invoice line was not preserved as unallocated actual cost: ' + JSON.stringify(aggregate ?? { rows: (reconciliation?.data?.rows ?? []).map(r => ({ provider: r.provider, periodStart: r.periodStart, periodEnd: r.periodEnd })), want: { provider, periodStart, periodEnd } }))
      }
    }

    const csvStart = new Date(Date.now() - 60 * 60_000).toISOString()
    const csvEnd = new Date(Date.now() - 30 * 60_000).toISOString()
    const csvPeriodStart = new Date(Date.parse(csvStart) - 60_000).toISOString()
    const csvPeriodEnd = new Date(Date.parse(csvEnd) + 60_000).toISOString()
    await importAndAssertAggregate({
      format: 'openai_cost_csv',
      invoiceId: 'phase1-openai-csv-' + Date.now(),
      periodStart: csvPeriodStart,
      periodEnd: csvPeriodEnd,
      csv: [
        'start_time,end_time,line_item,amount,project_id',
        csvStart + ',' + csvEnd + ',gpt-4o-mini input tokens,0.000015,phase1-local-project',
      ].join(String.fromCharCode(10)),
    }, 'openai', csvStart, csvEnd, 'OpenAI Cost CSV') // lines keep their own bucket period; the padded invoice period only has to contain them

    const apiBucketStart = Math.floor(Date.now() / 1000) - 180
    const apiBucketEnd = apiBucketStart + 60
    const apiPeriodStart = new Date((apiBucketStart - 60) * 1000).toISOString()
    const apiPeriodEnd = new Date((apiBucketEnd + 60) * 1000).toISOString()
    await importAndAssertAggregate({
      format: 'openai_cost_json',
      invoiceId: 'phase1-openai-api-' + Date.now(),
      periodStart: apiPeriodStart,
      periodEnd: apiPeriodEnd,
      report: {
        has_more: false,
        data: [{
          start_time: apiBucketStart,
          end_time: apiBucketEnd,
          results: [{
            amount: { value: '0.000015', currency: 'usd' },
            line_item: 'gpt-4o-mini input tokens',
            project_id: 'phase1-local-project',
            service_tier: 'batch',
          }],
        }],
      },
    }, 'openai', new Date(apiBucketStart * 1000).toISOString(), new Date(apiBucketEnd * 1000).toISOString(), 'OpenAI Costs API JSON')

    const anthropicRefresh = new Date().toISOString()
    const anthropicEnd = new Date(Date.now() - 8 * 24 * 60 * 60_000)
    const anthropicStart = new Date(anthropicEnd.getTime() - 24 * 60 * 60_000)
    const anthropicPeriodStart = anthropicStart.toISOString()
    const anthropicPeriodEnd = anthropicEnd.toISOString()
    const anthropicGroup = {
      model: 'claude-haiku-4-5',
      inference_geo: 'us',
      cost_type: 'tokens',
      token_type: 'input_tokens',
      service_tier: 'standard',
    }
    const anthropicCost = { amount: '0.0015', currency: 'USD', list_amount: '0.0015' }
    await importAndAssertAggregate({
      format: 'anthropic_cost_json',
      invoiceId: 'phase1-anthropic-flat-' + Date.now(),
      periodStart: anthropicPeriodStart,
      periodEnd: anthropicPeriodEnd,
      dataRefreshedAt: anthropicRefresh,
      rows: [{
        starting_at: anthropicPeriodStart,
        ending_at: anthropicPeriodEnd,
        group: anthropicGroup,
        cost: anthropicCost,
      }],
    }, 'anthropic', anthropicPeriodStart, anthropicPeriodEnd, 'Anthropic flattened Analytics Cost JSON')

    const legacyEnd = new Date(anthropicStart.getTime() - 24 * 60 * 60_000)
    const legacyStart = new Date(legacyEnd.getTime() - 24 * 60 * 60_000)
    const legacyPeriodStart = legacyStart.toISOString()
    const legacyPeriodEnd = legacyEnd.toISOString()
    await importAndAssertAggregate({
      format: 'anthropic_cost_json',
      invoiceId: 'phase1-anthropic-legacy-' + Date.now(),
      periodStart: legacyPeriodStart,
      periodEnd: legacyPeriodEnd,
      report: {
        data_refreshed_at: anthropicRefresh,
        has_more: false,
        data: [{
          starting_at: legacyPeriodStart,
          ending_at: legacyPeriodEnd,
          results: [{ group: anthropicGroup, cost: anthropicCost }],
        }],
      },
    }, 'anthropic', legacyPeriodStart, legacyPeriodEnd, 'Anthropic legacy bucketed Cost JSON')

    const rejectedInvoiceIds = []
    const expectRejectedNativeImport = async (body, label, expectedMessage) => {
      rejectedInvoiceIds.push(body.invoiceId)
      const rejected = await request('/api/v1/ai/governance/invoices', {
        token: primary.token,
        method: 'POST',
        expectedStatus: 400,
        body: JSON.stringify(body),
      })
      if (rejected?.success !== false || !JSON.stringify(rejected).toLowerCase().includes(expectedMessage.toLowerCase())) {
        throw new Error(label + ' was not rejected with the expected fail-closed validation')
      }
    }

    // Incomplete provider pages and provisional Anthropic snapshots must never
    // become durable invoice lines, even if the first page has plausible costs.
    const rejectedPeriodStart = new Date(Date.now() - 10 * 24 * 60 * 60_000).toISOString()
    const rejectedPeriodEnd = new Date(Date.now() - 9 * 24 * 60 * 60_000).toISOString()
    const freshSnapshot = new Date().toISOString()
    const plausibleAnthropicRow = {
      starting_at: rejectedPeriodStart,
      ending_at: rejectedPeriodEnd,
      group: anthropicGroup,
      cost: anthropicCost,
    }
    await expectRejectedNativeImport({
      format: 'openai_cost_json',
      invoiceId: 'phase1-openai-incomplete-page-' + Date.now(),
      periodStart: rejectedPeriodStart,
      periodEnd: rejectedPeriodEnd,
      report: {
        has_more: true,
        data: [{
          start_time: Math.floor(Date.parse(rejectedPeriodStart) / 1000),
          end_time: Math.floor(Date.parse(rejectedPeriodEnd) / 1000),
          results: [{ amount: { value: '0.000015', currency: 'usd' }, line_item: 'incomplete page fixture' }],
        }],
      },
    }, 'OpenAI paginated Costs API report', 'paginated')

    await expectRejectedNativeImport({
      format: 'anthropic_cost_json',
      invoiceId: 'phase1-anthropic-incomplete-page-' + Date.now(),
      periodStart: rejectedPeriodStart,
      periodEnd: rejectedPeriodEnd,
      dataRefreshedAt: freshSnapshot,
      report: {
        has_more: true,
        data: [{ starting_at: rejectedPeriodStart, ending_at: rejectedPeriodEnd, results: [plausibleAnthropicRow] }],
      },
    }, 'Anthropic paginated Analytics Cost report', 'paginated')

    await expectRejectedNativeImport({
      format: 'anthropic_cost_json',
      invoiceId: 'phase1-anthropic-stale-snapshot-' + Date.now(),
      periodStart: rejectedPeriodStart,
      periodEnd: rejectedPeriodEnd,
      dataRefreshedAt: new Date(Date.now() - 25 * 60 * 60_000).toISOString(),
      rows: [plausibleAnthropicRow],
    }, 'Stale Anthropic Analytics Cost snapshot', 'no older than 24 hours')

    const provisionalEnd = new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString()
    const provisionalStart = new Date(Date.parse(provisionalEnd) - 24 * 60 * 60_000).toISOString()
    await expectRejectedNativeImport({
      format: 'anthropic_cost_json',
      invoiceId: 'phase1-anthropic-provisional-period-' + Date.now(),
      periodStart: provisionalStart,
      periodEnd: provisionalEnd,
      dataRefreshedAt: freshSnapshot,
      rows: [{
        starting_at: provisionalStart,
        ending_at: provisionalEnd,
        group: anthropicGroup,
        cost: anthropicCost,
      }],
    }, 'Provisional Anthropic Analytics Cost period', 'seven days')

    const { count: rejectedLineCount, error: rejectedLineError } = await localAdmin
      .from('ai_provider_invoice_lines')
      .select('id', { count: 'exact', head: true })
      .eq('org_id', localOrgId)
      .in('invoice_id', rejectedInvoiceIds)
    if (rejectedLineError || rejectedLineCount !== 0) {
      throw new Error('Rejected incomplete/provisional provider reports unexpectedly persisted invoice lines')
    }

    const thirdPartyStart = new Date(Date.now() - 5 * 60 * 60_000).toISOString()
    const thirdPartyEnd = new Date(Date.now() - 4 * 60 * 60_000).toISOString()
    const thirdPartyPeriodStart = new Date(Date.parse(thirdPartyStart) - 60_000).toISOString()
    const thirdPartyPeriodEnd = new Date(Date.parse(thirdPartyEnd) + 60_000).toISOString()
    const thirdPartyInvoiceId = 'phase1-aws-bedrock-normalized-' + Date.now()
    const thirdPartyRows = [
      ['usage', '0.000020', 'usage'],
      ['fee', '0.000003', 'fee'],
      ['tax', '0.000002', 'tax'],
      ['discount', '-0.000004', 'discount'],
      ['credit', '-0.000005', 'credit'],
      ['adjustment', '0.000001', 'adjustment'],
      ['refund', '-0.000002', 'refund'],
    ]
    const thirdPartyCsv = [
      'provider,invoice_id,line_item_id,period_start,period_end,currency,amount_usd,billing_category,description',
      ...thirdPartyRows.map(([lineId, amount, category]) =>
        'aws_bedrock,' + thirdPartyInvoiceId + ',' + lineId + ',' + thirdPartyPeriodStart + ',' + thirdPartyPeriodEnd
          + ',USD,' + amount + ',' + category + ',synthetic AWS Bedrock billing fixture'),
    ].join(String.fromCharCode(10))
    const thirdPartyImport = await request('/api/v1/ai/governance/invoices', {
      token: primary.token,
      method: 'POST',
      body: JSON.stringify({ format: 'normalized_csv', csv: thirdPartyCsv, expectedExportTotalUsd: '0.000015' }),
    })
    if (!thirdPartyImport?.success || thirdPartyImport?.data?.importedCount !== 7
      || thirdPartyImport?.data?.exportTotalCheck?.matches !== true) {
      throw new Error('Third-party signed charges, fees, taxes, discounts, credits and refunds did not import with the exact net subtotal')
    }
    const thirdPartySummary = await request('/api/v1/ai/governance/invoices', { token: primary.token })
    const thirdPartyRow = thirdPartySummary?.data?.rows?.find(item => item.provider === 'aws_bedrock'
      && Date.parse(item.periodStart) === Date.parse(thirdPartyPeriodStart)
      && Date.parse(item.periodEnd) === Date.parse(thirdPartyPeriodEnd))
    if (!thirdPartyRow || Number(thirdPartyRow.lineCount) !== 7
      || String(thirdPartyRow.unallocatedActualMicrousd) !== '15'
      || String(thirdPartyRow.unmatchedActualMicrousd) !== '15'
      || Number(thirdPartyRow.unmatchedRequestLines) !== 7) {
      throw new Error('Third-party invoice adjustments were not preserved as seven signed, unallocated billing lines')
    }

    const awsCurPeriodStart = new Date(Date.now() - 9 * 60 * 60_000).toISOString()
    const awsCurPeriodEnd = new Date(Date.now() - 8 * 60 * 60_000).toISOString()
    const awsUsageStart = new Date(Date.parse(awsCurPeriodStart) + 60_000).toISOString()
    const awsUsageEnd = new Date(Date.parse(awsCurPeriodEnd) - 60_000).toISOString()
    const awsCurInvoiceId = 'phase1-aws-bedrock-cur-' + Date.now()
    const awsCurLines = [
      ['usage-1','Usage','0.0000200000','InputTokens'],
      ['fee-1','Fee','0.0000030000','PriorityFee'],
      ['tax-1','Tax','0.0000020000','Tax'],
      ['discount-1','EdpDiscount','-0.0000040000','Discount'],
      ['credit-1','Credit','-0.0000050000','Credit'],
      ['adjustment-1','SavingsPlanNegation','0.0000010000','Adjustment'],
      ['refund-1','Refund','-0.0000020000','Refund'],
    ]
    const awsCurCsv = [
      'identity/LineItemId,lineItem/LineItemType,lineItem/UnblendedCost,lineItem/CurrencyCode,lineItem/ProductCode,bill/BillingPeriodStartDate,bill/BillingPeriodEndDate,lineItem/UsageStartDate,lineItem/UsageEndDate,lineItem/UsageType,product/region',
      ...awsCurLines.map(([id, type, amount, usageType]) =>
        [id, type, amount, 'USD', 'AmazonBedrock', awsCurPeriodStart, awsCurPeriodEnd, awsUsageStart, awsUsageEnd, usageType, 'us-east-1'].join(',')),
    ].join(String.fromCharCode(10))
    const awsCurImport = await request('/api/v1/ai/governance/invoices', {
      token: primary.token,
      method: 'POST',
      body: JSON.stringify({
        format: 'aws_cur_csv',
        invoiceId: awsCurInvoiceId,
        periodStart: awsCurPeriodStart,
        periodEnd: awsCurPeriodEnd,
        csv: awsCurCsv,
        expectedExportTotalUsd: '0.000015',
      }),
    })
    if (!awsCurImport?.success || awsCurImport?.data?.importedCount !== 7
      || awsCurImport?.data?.exportTotalCheck?.matches !== true) {
      throw new Error('Native AWS Bedrock CUR CSV did not import seven signed lines with the exact net export subtotal')
    }
    const awsCurSummary = await request('/api/v1/ai/governance/invoices', { token: primary.token })
    // Lines keep their own usage period (inside the billing period).
    const awsCurRow = awsCurSummary?.data?.rows?.find(item => item.provider === 'aws_bedrock'
      && Date.parse(item.periodStart) === Date.parse(awsUsageStart)
      && Date.parse(item.periodEnd) === Date.parse(awsUsageEnd))
    if (!awsCurRow || Number(awsCurRow.lineCount) !== 7
      || String(awsCurRow.unallocatedActualMicrousd) !== '15'
      || String(awsCurRow.unmatchedActualMicrousd) !== '15'
      || Number(awsCurRow.unmatchedRequestLines) !== 7) {
      throw new Error('Native AWS Bedrock CUR rows were not preserved as seven signed, unallocated invoice lines: ' + JSON.stringify(awsCurRow ?? (awsCurSummary?.data?.rows ?? []).filter(r => r.provider === 'aws_bedrock').map(r => [r.periodStart, r.periodEnd])))
    }
  }

  const awsCur2Start = new Date(Date.now() - 12 * 60 * 60_000).toISOString()
  const awsCur2End = new Date(Date.now() - 11 * 60 * 60_000).toISOString()
  const awsCur2UsageStart = new Date(Date.parse(awsCur2Start) + 60_000).toISOString()
  const awsCur2UsageEnd = new Date(Date.parse(awsCur2End) - 60_000).toISOString()
  const awsCur2Import = await request('/api/v1/ai/governance/invoices', {
    token: primary.token,
    method: 'POST',
    body: JSON.stringify({
      format: 'aws_cur_csv',
      invoiceId: 'phase1-aws-bedrock-cur2-' + Date.now(),
      periodStart: awsCur2Start,
      periodEnd: awsCur2End,
      csv: [
        'identity_line_item_id,line_item_line_item_type,line_item_unblended_cost,line_item_currency_code,line_item_product_code,bill_billing_period_start_date,bill_billing_period_end_date,line_item_usage_start_date,line_item_usage_end_date,line_item_usage_type,product_region_code',
        ['cur2-bedrock-1','Usage','0.0000150000','USD','AmazonBedrock',awsCur2Start,awsCur2End,awsCur2UsageStart,awsCur2UsageEnd,'InputTokens','us-west-2'].join(','),
      ].join(String.fromCharCode(10)),
      expectedExportTotalUsd: '0.000015',
    }),
  })
  if (!awsCur2Import?.success || awsCur2Import?.data?.importedCount !== 1
    || awsCur2Import?.data?.exportTotalCheck?.matches !== true) {
    throw new Error('AWS CUR 2.0 snake_case Data Exports import did not reconcile its exact export subtotal')
  }

  // Native AWS CUR negative runtime coverage: malformed supplied usage
  // boundaries must be rejected atomically, not silently replaced by the
  // invoice billing period. Rejected invoice identities must persist no lines.
  const awsCurRejectedIds = []
  for (const [label, usageStart, usageEnd] of [
    ['bad-start', '2026-10-99T00:00:00Z', '2026-10-02T01:00:00Z'],
    ['bad-end', '2026-10-02T00:00:00Z', 'not-a-timestamp'],
  ]) {
    const invoiceId = 'phase1-aws-bedrock-cur-rejected-' + label + '-' + Date.now()
    awsCurRejectedIds.push(invoiceId)
    const rejected = await request('/api/v1/ai/governance/invoices', {
      token: primary.token,
      method: 'POST',
      expectedStatus: 400,
      body: JSON.stringify({
        format: 'aws_cur_csv',
        invoiceId,
        periodStart: '2026-10-01T00:00:00Z',
        periodEnd: '2026-11-01T00:00:00Z',
        csv: [
          'lineItem/LineItemType,lineItem/UnblendedCost,lineItem/CurrencyCode,lineItem/ProductCode,bill/BillingPeriodStartDate,bill/BillingPeriodEndDate,lineItem/UsageStartDate,lineItem/UsageEndDate',
          ['Usage','1.00','USD','AmazonBedrock','2026-10-01','2026-11-01',usageStart,usageEnd].join(','),
        ].join(String.fromCharCode(10)),
      }),
    })
    if (rejected?.success !== false) {
      throw new Error('Malformed AWS CUR ' + label + ' was not rejected by the authenticated invoice API')
    }
  }
  const { count: awsCurRejectedLineCount, error: awsCurRejectedLineError } = await localAdmin
    .from('ai_provider_invoice_lines')
    .select('id', { count: 'exact', head: true })
    .eq('org_id', localOrgId)
    .in('invoice_id', awsCurRejectedIds)
  if (awsCurRejectedLineError || awsCurRejectedLineCount !== 0) {
    throw new Error('Rejected malformed AWS CUR reports unexpectedly persisted invoice lines')
  }

  // Exercise every direct completion/embedding API route with the same
  // instrumented loopback provider and inspect the shared budget ledger.
  const rag = await request('/api/v1/ai/rag/query', {
    token: primary.token,
    method: 'POST',
    body: JSON.stringify({ projectId, query: 'What does this automation workflow do?' }),
  })
  if (!rag?.success) throw new Error('Instrumented RAG query did not complete')
  await assertCompletedReservation('rag', 2)

  const generated = await request('/api/v1/ai/workflows/generate', {
    token: primary.token,
    method: 'POST',
    body: JSON.stringify({ projectId, description: 'Create a small workflow that starts with a trigger.' }),
  })
  if (!generated?.success || !generated?.data?.definition) throw new Error('Instrumented workflow generation did not return a draft')
  await assertCompletedReservation('workflow-generate')

  const explained = await request('/api/v1/ai/workflows/explain', {
    token: primary.token,
    method: 'POST',
    body: JSON.stringify({ projectId, workflowId }),
  })
  if (!explained?.success || typeof explained?.data?.explanation !== 'string') throw new Error('Instrumented workflow explanation did not return text')
  const explanationReservation = await assertCompletedReservation('workflow-explain')
  await verifyPricingProfileRuntime()
  await verifyInvoiceImportRuntime(explanationReservation)

  const diagnosis = await request('/api/v1/ai/executions/debug', {
    token: primary.token,
    method: 'POST',
    body: JSON.stringify({ executionId }),
  })
  if (!diagnosis?.success || !diagnosis?.data?.diagnosis || !diagnosis?.data?.incident?.id) {
    throw new Error('Instrumented execution diagnosis did not return a structured result and durable incident id')
  }
  const incidentHistory = await request(`/api/v1/ai/executions/incidents?executionId=${encodeURIComponent(executionId)}`, { token: primary.token })
  if (!incidentHistory?.success || !Array.isArray(incidentHistory?.data)
    || !incidentHistory.data.some((incident) => incident.id === diagnosis.data.incident.id)) {
    throw new Error('Execution diagnosis was not persisted in the incident history endpoint')
  }
  await assertCompletedReservation('execution-debug')

  // Exercise the authenticated repair lifecycle through the public API, not
  // only the SQL RPC tests. The failed execution is seeded in the disposable
  // database so this test never invokes an external provider or repeats a
  // real side effect.
  const repairWorkflowId = await createActiveWorkflow(`E2E AI Ops Repair ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'read-http', type: 'http_request', position: { x: 300, y: 0 }, data: {
        method: 'GET', url: 'https://example.com/health', maxRetries: 2, timeout: 30000,
      } },
    ],
    edges: [{ id: 'trigger-read-http', source: 'trigger', target: 'read-http' }],
    variables: [],
  })
  const repairWorkflowResponse = await request(`/api/v1/workflows/${repairWorkflowId}`, { token: primary.token })
  const repairDefinition = repairWorkflowResponse?.data?.definition
  const repairBaseVersion = Number(repairWorkflowResponse?.data?.version)
  if (!repairDefinition || !Number.isInteger(repairBaseVersion)) {
    throw new Error('AI Ops repair fixture did not load its persisted workflow definition and version')
  }
  const seededExecution = await localAdmin.from('executions').insert({
    id: `exec-${crypto.randomUUID()}`,
    workflow_id: repairWorkflowId,
    project_id: projectId,
    status: 'failed',
    workflow_version: repairBaseVersion,
    workflow_definition: repairDefinition,
    created_by: primary.user.id,
  }).select('id').single()
  if (seededExecution.error || !seededExecution.data?.id) {
    throw new Error(`Could not seed the disposable failed execution for AI Ops repair: ${seededExecution.error?.message || 'missing execution id'}`)
  }
  const seededIncident = await localAdmin.rpc('create_execution_ai_incident', {
    p_org_id: localOrgId,
    p_project_id: projectId,
    p_workflow_id: repairWorkflowId,
    p_execution_id: seededExecution.data.id,
    p_actor_id: primary.user.id,
    p_evidence_sha256: 'c'.repeat(64),
    p_diagnosis: { summary: 'Instrumented read-only HTTP failure', likelyCause: 'Transient upstream response', confidence: 'high', findings: [], suggestedFixes: [], safeToRetry: false },
    p_proposal_diff: [{ nodeId: 'read-http', path: 'data.maxRetries', before: 2, after: 1, rationale: 'Reduce repeated read-only requests while the upstream service is unstable.' }],
    p_base_workflow_version: repairBaseVersion,
  })
  const repairIncident = seededIncident.data
  if (seededIncident.error || !repairIncident?.id || !repairIncident?.proposal_sha256) {
    throw new Error(`Could not persist the AI Ops repair proposal fixture: ${seededIncident.error?.message || JSON.stringify(repairIncident)}`)
  }

  const memberIncidentHistory = await request(`/api/v1/ai/executions/incidents?executionId=${encodeURIComponent(seededExecution.data.id)}`, {
    token: secondUser.token,
  })
  if ((memberIncidentHistory?.data || []).some(item => item.id === repairIncident.id)) {
    throw new Error('A member was able to read another user\'s private execution diagnosis by supplying its execution ID')
  }
  const ownerIncidentHistory = await request(`/api/v1/ai/executions/incidents?executionId=${encodeURIComponent(seededExecution.data.id)}`, {
    token: primary.token,
  })
  if (!(ownerIncidentHistory?.data || []).some(item => item.id === repairIncident.id)) {
    throw new Error('Owner incident history did not return the persisted diagnosis for its execution')
  }

  const memberApproval = await request(`/api/v1/ai/executions/incidents/${repairIncident.id}`, {
    token: secondUser.token,
    method: 'PATCH',
    expectedStatus: 403,
    body: JSON.stringify({ status: 'approved', proposalSha256: repairIncident.proposal_sha256 }),
  })
  if (memberApproval?.success !== false) {
    throw new Error('A member role was able to approve an AI Ops repair proposal')
  }
  const approval = await request(`/api/v1/ai/executions/incidents/${repairIncident.id}`, {
    token: primary.token,
    method: 'PATCH',
    body: JSON.stringify({ status: 'approved', proposalSha256: repairIncident.proposal_sha256, note: 'Disposable authenticated E2E approval' }),
  })
  if (!approval?.success || approval?.data?.status !== 'approved') {
    throw new Error('Owner could not approve the persisted AI Ops repair through the authenticated API')
  }
  const repeatedApproval = await request(`/api/v1/ai/executions/incidents/${repairIncident.id}`, {
    token: primary.token,
    method: 'PATCH',
    body: JSON.stringify({ status: 'approved', proposalSha256: repairIncident.proposal_sha256, note: 'Idempotent approval replay' }),
  })
  if (!repeatedApproval?.success || repeatedApproval?.data?.already_resolved !== true) {
    throw new Error('Repeated AI Ops approval did not return the original review decision idempotently')
  }
  const appliedRepair = await request(`/api/v1/ai/executions/incidents/${repairIncident.id}/apply`, {
    token: primary.token,
    method: 'POST',
    body: JSON.stringify({ proposalSha256: repairIncident.proposal_sha256 }),
  })
  if (!appliedRepair?.success || appliedRepair?.data?.status !== 'applied'
    || Number(appliedRepair?.data?.version) !== repairBaseVersion + 1) {
    throw new Error('Approved AI Ops repair was not applied as the next workflow version through the authenticated API')
  }
  const repairedWorkflow = await request(`/api/v1/workflows/${repairWorkflowId}`, { token: primary.token })
  const repairedNode = repairedWorkflow?.data?.definition?.nodes?.find(node => node.id === 'read-http')
  if (Number(repairedWorkflow?.data?.version) !== repairBaseVersion + 1 || Number(repairedNode?.data?.maxRetries) !== 1) {
    throw new Error('AI Ops repair API did not persist the bounded retry reduction and workflow version')
  }
  const repeatedApply = await request(`/api/v1/ai/executions/incidents/${repairIncident.id}/apply`, {
    token: primary.token,
    method: 'POST',
    body: JSON.stringify({ proposalSha256: repairIncident.proposal_sha256 }),
  })
  if (!repeatedApply?.success || repeatedApply?.data?.alreadyApplied !== true
    || Number(repeatedApply?.data?.version) !== repairBaseVersion + 1) {
    throw new Error('Repeated AI Ops apply did not return the original applied workflow version idempotently')
  }

  const appliedIncidentFeed = await request('/api/v1/ai/executions/incidents', { token: primary.token })
  const appliedIncidentView = (appliedIncidentFeed?.data || []).find(item => item.id === repairIncident.id)
  if (appliedIncidentView?.outcomeStatus !== 'awaiting_verification'
    || appliedIncidentView?.appliedVersion !== repairBaseVersion + 1) {
    throw new Error('AI Operations incident feed did not expose the applied version and pending verification outcome')
  }

  // A proposal approved against an earlier workflow revision must be rejected
  // at the transactional apply boundary after a concurrent workflow edit.
  const staleWorkflowId = await createActiveWorkflow(`E2E AI Ops Stale Repair ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'read-http', type: 'http_request', position: { x: 300, y: 0 }, data: {
        method: 'GET', url: 'https://example.com/health', maxRetries: 2, timeout: 30000,
      } },
    ],
    edges: [{ id: 'trigger-read-http', source: 'trigger', target: 'read-http' }],
    variables: [],
  })
  const staleWorkflowResponse = await request(`/api/v1/workflows/${staleWorkflowId}`, { token: primary.token })
  const staleDefinition = staleWorkflowResponse?.data?.definition
  const staleBaseVersion = Number(staleWorkflowResponse?.data?.version)
  if (!staleDefinition || !Number.isInteger(staleBaseVersion)) throw new Error('Stale repair fixture could not load its workflow snapshot')
  const staleExecution = await localAdmin.from('executions').insert({
    id: `exec-${crypto.randomUUID()}`,
    workflow_id: staleWorkflowId,
    project_id: projectId,
    status: 'failed',
    workflow_version: staleBaseVersion,
    workflow_definition: staleDefinition,
    created_by: primary.user.id,
  }).select('id').single()
  if (staleExecution.error || !staleExecution.data?.id) throw new Error('Could not seed the stale repair execution')
  const staleIncidentResult = await localAdmin.rpc('create_execution_ai_incident', {
    p_org_id: localOrgId,
    p_project_id: projectId,
    p_workflow_id: staleWorkflowId,
    p_execution_id: staleExecution.data.id,
    p_actor_id: primary.user.id,
    p_evidence_sha256: 'd'.repeat(64),
    p_diagnosis: { summary: 'Stale repair proposal fixture', likelyCause: 'Workflow revision changed', confidence: 'high', findings: [], suggestedFixes: [], safeToRetry: false },
    p_proposal_diff: [{ nodeId: 'read-http', path: 'data.maxRetries', before: 2, after: 1, rationale: 'Bound read-only retries.' }],
    p_base_workflow_version: staleBaseVersion,
  })
  const staleIncident = staleIncidentResult.data
  if (staleIncidentResult.error || !staleIncident?.id || !staleIncident?.proposal_sha256) {
    throw new Error('Could not persist the stale repair proposal fixture')
  }
  const staleApproval = await request(`/api/v1/ai/executions/incidents/${staleIncident.id}`, {
    token: primary.token,
    method: 'PATCH',
    body: JSON.stringify({ status: 'approved', proposalSha256: staleIncident.proposal_sha256 }),
  })
  if (!staleApproval?.success || staleApproval?.data?.status !== 'approved') throw new Error('Stale repair fixture could not be approved')
  const changedStaleDefinition = structuredClone(staleDefinition)
  changedStaleDefinition.nodes.find(node => node.id === 'read-http').data.timeout = 45000
  const changedStaleWorkflow = await request(`/api/v1/workflows/${staleWorkflowId}`, {
    token: primary.token,
    method: 'PUT',
    body: JSON.stringify({ name: staleWorkflowResponse.data.name, definition: changedStaleDefinition, isActive: true, confirmPublish: true }),
  })
  if (!changedStaleWorkflow?.success) throw new Error('Concurrent workflow edit was rejected')
  const latestStaleWorkflow = await request(`/api/v1/workflows/${staleWorkflowId}`, { token: primary.token })
  if (Number(latestStaleWorkflow?.data?.version) <= staleBaseVersion) {
    throw new Error('Concurrent workflow edit did not advance the stale repair fixture version')
  }
  const staleApply = await request(`/api/v1/ai/executions/incidents/${staleIncident.id}/apply`, {
    token: primary.token,
    method: 'POST',
    expectedStatus: 409,
    body: JSON.stringify({ proposalSha256: staleIncident.proposal_sha256 }),
  })
  if (staleApply?.code !== 'REPAIR_PROPOSAL_STALE' || staleApply?.success !== false) {
    throw new Error('AI Ops applied a repair proposal after its base workflow revision changed')
  }
  const { data: staleIncidentRow, error: staleIncidentReadError } = await localAdmin.from('execution_ai_incidents')
    .select('status').eq('id', staleIncident.id).single()
  if (staleIncidentReadError || staleIncidentRow?.status !== 'stale') {
    throw new Error('Stale AI Ops proposal status was not persisted by the apply transaction')
  }
  const { data: repairEvents, error: repairEventsError } = await localAdmin.from('execution_ai_incident_events')
    .select('event_type').eq('incident_id', repairIncident.id)
  const repairEventTypes = new Set((repairEvents || []).map(event => event.event_type))
  if (repairEventsError || !repairEventTypes.has('approved') || !repairEventTypes.has('applied')) {
    throw new Error('AI Ops approval and apply actions were not retained in the append-only incident event ledger')
  }

  const providerErrorWorkflowId = await createActiveWorkflow(`provider-error Phase 1 diagnostic fixture ${Date.now()}`, {
    nodes: [{ id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} }],
    edges: [],
    variables: [],
  })
  const providerErrorStart = await request(`/api/v1/workflows/${providerErrorWorkflowId}/execute`, {
    method: 'POST',
    headers: { 'Idempotency-Key': `phase1-diagnostic-error-${Date.now()}` },
    body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
  })
  const providerErrorExecutionId = providerErrorStart?.data?.executionId
  if (!providerErrorExecutionId) throw new Error('Diagnostic provider-error fixture did not create an execution')
  let providerErrorStatus = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${providerErrorExecutionId}`)
    providerErrorStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(providerErrorStatus)) break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (providerErrorStatus !== 'completed') throw new Error('Diagnostic provider-error fixture execution did not complete')
  const failedExplanation = await request('/api/v1/ai/workflows/explain', {
    token: primary.token,
    method: 'POST',
    expectedStatus: 500,
    body: JSON.stringify({ projectId, workflowId: providerErrorWorkflowId }),
  })
  if (failedExplanation?.success !== false) throw new Error('Workflow explanation provider failure was not surfaced')
  await assertFailedReservation('workflow-explain')
  const failedDiagnosis = await request('/api/v1/ai/executions/debug', {
    token: primary.token,
    method: 'POST',
    expectedStatus: 500,
    body: JSON.stringify({ executionId: providerErrorExecutionId }),
  })
  if (failedDiagnosis?.success !== false) throw new Error('Execution diagnosis provider failure was not surfaced')
  await assertFailedReservation('execution-debug')

  const ingestion = await request('/api/v1/knowledge-base', {
    token: primary.token,
    method: 'POST',
    body: JSON.stringify({
      projectId,
      source: 'text',
      sourcePath: 'phase1/local-budget-fixture.txt',
      content: 'A local fixture used to verify knowledge-base embedding budgets and provider request attribution.',
    }),
  })
  if (!ingestion?.success) throw new Error('Instrumented knowledge-base ingestion did not complete')
  await assertCompletedReservation('knowledge-base-ingest')

  const aiNodeWorkflowId = await createActiveWorkflow(`E2E AI Node Budget ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'ai-node', type: 'ai_agent', position: { x: 300, y: 0 }, data: {
        provider: 'local',
        model: 'phase1-instrumented-model',
        userMessage: 'Return a short confirmation for the workflow node budget test.',
        maxTokens: 32,
        temperature: 0,
      } },
    ],
    edges: [{ id: 'trigger-ai', source: 'trigger', target: 'ai-node' }],
    variables: [],
  })
  const aiNodeStart = await request(`/api/v1/workflows/${aiNodeWorkflowId}/execute`, {
    method: 'POST',
    headers: { 'Idempotency-Key': `phase1-ai-node-${Date.now()}` },
    body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
  })
  const aiNodeExecutionId = aiNodeStart?.data?.executionId
  if (!aiNodeExecutionId) throw new Error('AI workflow node execution did not return an id')
  let aiNodeStatus = null
  let aiNodeDetail = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${aiNodeExecutionId}`)
    aiNodeStatus = detail?.data?.status
    aiNodeDetail = detail?.data
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(aiNodeStatus)) break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (aiNodeStatus !== 'completed') throw new Error(`Instrumented AI workflow node did not complete: ${aiNodeStatus} ${JSON.stringify(aiNodeDetail?.error ?? null)}`)
  const { data: aiNodeReservation, error: aiNodeReservationError } = await localAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,provider,provider_request_ids')
    .eq('org_id', localOrgId)
    .like('run_id', `${aiNodeExecutionId}:%`)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (aiNodeReservationError || aiNodeReservation?.status !== 'completed'
    || Number(aiNodeReservation.actual_tokens) !== 15 || aiNodeReservation.provider !== 'local'
    || !Array.isArray(aiNodeReservation.provider_request_ids)
    || !aiNodeReservation.provider_request_ids.some(id => String(id).startsWith('phase1-local-provider-'))) {
    throw new Error('Workflow AI node bypassed shared budget enforcement or provider request attribution')
  }

  // Conversation Trigger: a customer message starts a run, the chat is saved, and a second message from the
  // same customer joins the same chat with its history.
  const conversationCustomer = `e2e-customer-${Date.now()}`
  const conversationWorkflowId = await createActiveWorkflow(`E2E Conversation Trigger ${Date.now()}`, {
    nodes: [
      { id: 'chat', type: 'conversation_trigger', position: { x: 0, y: 0 }, data: { channel: 'whatsapp' } },
      { id: 'note', type: 'set_variable', position: { x: 300, y: 0 }, data: { variableName: 'received', value: '{{ chat.message }}' } },
    ],
    edges: [{ id: 'chat-note', source: 'chat', target: 'note' }],
    variables: [],
  })
  const runConversationTurn = async (message) => {
    const start = await request(`/api/v1/workflows/${conversationWorkflowId}/execute`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `e2e-conversation-${Date.now()}-${Math.random()}` },
      body: JSON.stringify({ triggerType: 'api', triggerData: { message, customerId: conversationCustomer, channel: 'whatsapp' } }),
    })
    const id = start?.data?.executionId
    if (!id) throw new Error('Conversation trigger run did not return an execution id')
    let detail = null
    for (let i = 0; i < 40; i += 1) {
      detail = (await request(`/api/v1/executions/${id}`))?.data
      if (['completed', 'failed', 'timeout', 'cancelled'].includes(detail?.status)) break
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    if (detail?.status !== 'completed') throw new Error(`Conversation trigger run did not complete: ${detail?.status} ${JSON.stringify(detail?.error ?? null)}`)
  }
  await runConversationTurn('Hello, do you have this in stock?')
  await runConversationTurn('And how long is delivery?')
  const { data: conversationRows, error: conversationError } = await localAdmin.from('office_blueprint_conversations')
    .select('id,message_count,messages')
    .eq('org_id', localOrgId)
    .eq('channel', 'whatsapp')
    .eq('customer_id', conversationCustomer)
  const customerTexts = (conversationRows?.[0]?.messages ?? []).filter(item => item?.role === 'customer').map(item => item.content)
  if (conversationError || conversationRows?.length !== 1 || customerTexts.length !== 2
    || customerTexts[0] !== 'Hello, do you have this in stock?' || customerTexts[1] !== 'And how long is delivery?') {
    throw new Error(`Conversation trigger did not keep one chat with both messages: ${JSON.stringify({ conversationError, rows: conversationRows?.length, customerTexts })}`)
  }

  // Inspect a real execution that completed an external AI provider action.
  // This proves the read/detail and step-log paths do not re-run side effects.
  const providerCallsBeforeInspection = fakeLlmCalls
  const { count: aiCheckpointsBeforeInspection, error: aiCheckpointReadError } = await localAdmin.from('node_executions')
    .select('id', { count: 'exact', head: true })
    .eq('execution_id', aiNodeExecutionId)
    .eq('node_id', 'ai-node')
    .eq('status', 'success')
  await request(`/api/v1/executions/${aiNodeExecutionId}`)
  await request(`/api/v1/executions/${aiNodeExecutionId}/logs?limit=200`)
  const { count: aiCheckpointsAfterInspection, error: aiCheckpointAfterReadError } = await localAdmin.from('node_executions')
    .select('id', { count: 'exact', head: true })
    .eq('execution_id', aiNodeExecutionId)
    .eq('node_id', 'ai-node')
    .eq('status', 'success')
  if (fakeLlmCalls !== providerCallsBeforeInspection
    || aiCheckpointReadError
    || aiCheckpointAfterReadError
    || aiCheckpointsBeforeInspection !== 1
    || aiCheckpointsAfterInspection !== aiCheckpointsBeforeInspection) {
    throw new Error('Inspecting a completed AI execution repeated its provider side effect or changed its durable checkpoint')
  }

  // Simulate a worker crash after the external provider result and node-success
  // checkpoint were committed but before execution completion was observed.
  // Recovery must replay the DAG from durable checkpoints, not call the provider
  // again or create a second node-execution record.
  const providerCallsBeforeCheckpointResume = fakeLlmCalls
  const staleCheckpointAt = new Date(Date.now() - 5 * 60_000).toISOString()
  const { data: interruptedCheckpointExecution, error: interruptCheckpointError } = await localAdmin.from('executions')
    .update({
      status: 'running',
      started_at: staleCheckpointAt,
      finished_at: null,
      worker_lease_id: null,
      worker_heartbeat_at: staleCheckpointAt,
      error: null,
    })
    .eq('id', aiNodeExecutionId)
    .eq('status', 'completed')
    .select('id')
    .maybeSingle()
  if (interruptCheckpointError || !interruptedCheckpointExecution?.id) {
    throw new Error('Could not stage a stale execution with a committed AI success checkpoint')
  }
  let checkpointResumedStatus = null
  for (let i = 0; i < 90; i += 1) {
    const detail = await request(`/api/v1/executions/${aiNodeExecutionId}`)
    checkpointResumedStatus = detail?.data?.status
    if (checkpointResumedStatus === 'completed') break
    if (['failed', 'timeout', 'cancelled'].includes(checkpointResumedStatus)) break
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  const { count: successfulAiNodeCheckpointCount, error: aiNodeCheckpointCountError } = await localAdmin.from('node_executions')
    .select('id', { count: 'exact', head: true })
    .eq('execution_id', aiNodeExecutionId)
    .eq('node_id', 'ai-node')
    .eq('status', 'success')
  if (checkpointResumedStatus !== 'completed'
    || fakeLlmCalls !== providerCallsBeforeCheckpointResume
    || aiNodeCheckpointCountError
    || successfulAiNodeCheckpointCount !== 1) {
    throw new Error('Checkpoint recovery repeated a completed AI provider side effect or duplicated its successful node record')
  }

  // A completed billable provider call followed by a deterministic pure
  // node failure must not be restarted from the beginning: the retry API
  // should reject it before it can issue a second provider request.
  const unsafeRetryWorkflowId = await createActiveWorkflow(`E2E Unsafe AI Retry Guard ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'billable-ai', type: 'openai_completion', position: { x: 300, y: 0 }, data: {
        model: 'gpt-4o-mini', prompt: 'successful provider call before safe retry guard', maxTokens: 32, temperature: 0,
      } },
      { id: 'broken-formula', type: 'formula', position: { x: 600, y: 0 }, data: { expression: '(' } },
    ],
    edges: [
      { id: 'trigger-ai', source: 'trigger', target: 'billable-ai' },
      { id: 'ai-broken-formula', source: 'billable-ai', target: 'broken-formula' },
    ],
    variables: [],
  })
  const unsafeRetryCallsBefore = fakeLlmCalls
  const unsafeRetryStart = await request(`/api/v1/workflows/${unsafeRetryWorkflowId}/execute`, {
    method: 'POST',
    body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
  })
  const unsafeRetryExecutionId = unsafeRetryStart?.data?.executionId
  if (!unsafeRetryExecutionId) throw new Error('Unsafe AI retry guard workflow did not create an execution')
  let unsafeRetryStatus = null
  for (let i = 0; i < 60; i += 1) {
    const detail = await request(`/api/v1/executions/${unsafeRetryExecutionId}`)
    unsafeRetryStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(unsafeRetryStatus)) break
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  if (unsafeRetryStatus !== 'failed' || fakeLlmCalls !== unsafeRetryCallsBefore + 1) {
    throw new Error('Unsafe retry fixture did not complete exactly one billable provider call before failing')
  }
  const unsafeRetryResponse = await request(`/api/v1/executions/${unsafeRetryExecutionId}/retry`, {
    method: 'POST',
    expectedStatus: 409,
  })
  await new Promise(resolve => setTimeout(resolve, 500))
  if (unsafeRetryResponse?.code !== 'RETRY_MAY_DUPLICATE_SIDE_EFFECT'
    || fakeLlmCalls !== unsafeRetryCallsBefore + 1) {
    throw new Error('Full-workflow retry repeated a completed AI provider call instead of failing closed')
  }

  // A provider timeout and an explicit execution cancellation both retain the
  // full reserved budget. The fake provider deliberately delays its response
  // after accepting the request, so the caller cannot infer zero usage.
  const timeoutAiWorkflowId = await createActiveWorkflow(`E2E AI Provider Timeout ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'slow-ai', type: 'openai_completion', position: { x: 300, y: 0 }, data: {
        model: 'gpt-4o-mini', prompt: 'slow-provider timeout verification', maxTokens: 32, temperature: 0,
      } },
    ],
    edges: [{ id: 'trigger-slow-ai', source: 'trigger', target: 'slow-ai' }],
    variables: [],
  })
  const timeoutCallsBefore = fakeLlmCalls
  const timeoutStart = await request(`/api/v1/workflows/${timeoutAiWorkflowId}/execute`, {
    method: 'POST',
    body: JSON.stringify({ triggerType: 'api', triggerData: {}, timeoutMs: 1000 }),
  })
  const timeoutExecutionId = timeoutStart?.data?.executionId
  if (!timeoutExecutionId) throw new Error('Timed AI provider workflow did not create an execution')
  for (let i = 0; i < 40 && fakeLlmCalls === timeoutCallsBefore; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  if (fakeLlmCalls !== timeoutCallsBefore + 1) throw new Error('AI timeout fixture never reached the instrumented provider')
  let timeoutExecutionStatus = null
  let timeoutReservation = null
  let timeoutReservationError = null
  // The worker persists the execution's terminal state before its final budget
  // settlement completes. Poll both records so this E2E does not race that
  // deliberately separate durable settlement step.
  for (let i = 0; i < 80; i += 1) {
    const detail = await request(`/api/v1/executions/${timeoutExecutionId}`)
    timeoutExecutionStatus = detail?.data?.status
    const reservation = await localAdmin.from('ai_budget_reservations')
      .select('status,actual_tokens,reserved_tokens,pending_status')
      .eq('org_id', localOrgId)
      .like('run_id', `${timeoutExecutionId}:%`)
      .maybeSingle()
    timeoutReservation = reservation.data
    timeoutReservationError = reservation.error
    const retainedTimeoutReservation = timeoutReservation
      && (timeoutReservation.status === 'failed' || timeoutReservation.status === 'reserved')
      && timeoutReservation.actual_tokens === null
      && timeoutReservation.pending_status === 'failed'
      && Number(timeoutReservation.reserved_tokens) >= 1
    if (timeoutExecutionStatus === 'failed' && !timeoutReservationError && retainedTimeoutReservation) break
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  const timeoutReservationRetained = timeoutReservation
    && (timeoutReservation.status === 'failed' || timeoutReservation.status === 'reserved')
    && timeoutReservation.actual_tokens === null
    && timeoutReservation.pending_status === 'failed'
    && Number(timeoutReservation.reserved_tokens) >= 1
  if (timeoutExecutionStatus !== 'failed' || timeoutReservationError || !timeoutReservationRetained) {
    throw new Error('Timed-out AI provider request did not retain its full conservative budget reservation: '
      + JSON.stringify({ executionStatus: timeoutExecutionStatus, reservation: timeoutReservation, reservationError: timeoutReservationError?.message }))
  }

  const cancellationAiWorkflowId = await createActiveWorkflow(`E2E AI Provider Cancellation ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'slow-ai-cancel', type: 'openai_completion', position: { x: 300, y: 0 }, data: {
        model: 'gpt-4o-mini', prompt: 'slow-provider cancellation verification', maxTokens: 32, temperature: 0,
      } },
    ],
    edges: [{ id: 'trigger-slow-ai-cancel', source: 'trigger', target: 'slow-ai-cancel' }],
    variables: [],
  })
  const cancellationCallsBefore = fakeLlmCalls
  const cancellationStart = await request(`/api/v1/workflows/${cancellationAiWorkflowId}/execute`, {
    method: 'POST',
    body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
  })
  const cancellationExecutionId = cancellationStart?.data?.executionId
  if (!cancellationExecutionId) throw new Error('Cancellable AI provider workflow did not create an execution')
  for (let i = 0; i < 40 && fakeLlmCalls === cancellationCallsBefore; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  if (fakeLlmCalls !== cancellationCallsBefore + 1) throw new Error('AI cancellation fixture never reached the instrumented provider')
  const cancellationResponse = await request(`/api/v1/executions/${cancellationExecutionId}/cancel`, { method: 'POST' })
  if (!cancellationResponse?.success) throw new Error('Could not cancel an execution while its AI provider request was in flight')
  let cancellationReservation = null
  for (let i = 0; i < 100; i += 1) {
    const { data, error } = await localAdmin.from('ai_budget_reservations')
      .select('status,actual_tokens,reserved_tokens,pending_status')
      .eq('org_id', localOrgId)
      .like('run_id', `${cancellationExecutionId}:%`)
      .maybeSingle()
    if (error) throw new Error(`Could not inspect cancelled AI budget reservation: ${error.message}`)
    cancellationReservation = data
    const retainedCancellationReservation = cancellationReservation
      && (cancellationReservation.status === 'failed' || cancellationReservation.status === 'reserved')
      && cancellationReservation.actual_tokens === null
      && cancellationReservation.pending_status === 'failed'
      && Number(cancellationReservation.reserved_tokens) >= 1
    if (retainedCancellationReservation) break
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  const cancellationReservationRetained = cancellationReservation
    && (cancellationReservation.status === 'failed' || cancellationReservation.status === 'reserved')
    && cancellationReservation.actual_tokens === null
    && cancellationReservation.pending_status === 'failed'
    && Number(cancellationReservation.reserved_tokens) >= 1
  if (!cancellationReservationRetained) {
    throw new Error('Cancelled in-flight AI provider request did not retain its full conservative budget reservation: ' + JSON.stringify(cancellationReservation))
  }

  const completionNodeWorkflowId = await createActiveWorkflow(`E2E OpenAI Completion Node ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'completion', type: 'openai_completion', position: { x: 300, y: 0 }, data: {
        model: 'gpt-4o-mini', prompt: 'Verify the OpenAI completion workflow node budget.', maxTokens: 32, temperature: 0,
      } },
    ],
    edges: [{ id: 'trigger-completion', source: 'trigger', target: 'completion' }],
    variables: [],
  })
  const completionNodeStart = await request(`/api/v1/workflows/${completionNodeWorkflowId}/execute`, {
    method: 'POST',
    headers: { 'Idempotency-Key': `phase1-completion-node-${Date.now()}` },
    body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
  })
  const completionNodeExecutionId = completionNodeStart?.data?.executionId
  if (!completionNodeExecutionId) throw new Error('OpenAI completion workflow node did not create an execution')
  let completionNodeStatus = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${completionNodeExecutionId}`)
    completionNodeStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(completionNodeStatus)) break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (completionNodeStatus !== 'completed') throw new Error(`OpenAI completion workflow node did not complete: ${completionNodeStatus}`)
  const { data: completionNodeReservation, error: completionNodeReservationError } = await localAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,provider,provider_request_ids')
    .eq('org_id', localOrgId)
    .eq('provider', 'local')
    .like('run_id', `${completionNodeExecutionId}:%`)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (completionNodeReservationError || completionNodeReservation?.status !== 'completed'
    || Number(completionNodeReservation.actual_tokens) !== 15
    || !completionNodeReservation.provider_request_ids?.some(id => String(id).startsWith('phase1-local-provider-'))) {
    const { data: anyCompletionReservations } = await localAdmin.from('ai_budget_reservations')
      .select('*')
      .eq('org_id', localOrgId)
      .like('run_id', `${completionNodeExecutionId}%`)
    throw new Error('OpenAI completion workflow node did not use the shared local-provider budget ledger: ' + JSON.stringify({ completionNodeReservation, completionNodeReservationError: completionNodeReservationError?.message, anyCompletionReservations }))
  }

  const ragNodeWorkflowId = await createActiveWorkflow(`E2E RAG Workflow Node ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'rag-node', type: 'rag_query', position: { x: 300, y: 0 }, data: {
        query: 'A local fixture used to verify knowledge-base embedding budgets and provider request attribution.',
        topK: 5,
        minScore: 0,
        model: 'gpt-4o-mini',
      } },
    ],
    edges: [{ id: 'trigger-rag', source: 'trigger', target: 'rag-node' }],
    variables: [],
  })
  const ragNodeStart = await request(`/api/v1/workflows/${ragNodeWorkflowId}/execute`, {
    method: 'POST',
    headers: { 'Idempotency-Key': `phase1-rag-node-${Date.now()}` },
    body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
  })
  const ragNodeExecutionId = ragNodeStart?.data?.executionId
  if (!ragNodeExecutionId) throw new Error('RAG workflow node did not create an execution')
  let ragNodeStatus = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${ragNodeExecutionId}`)
    ragNodeStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(ragNodeStatus)) break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (ragNodeStatus !== 'completed') throw new Error(`RAG workflow node did not complete: ${ragNodeStatus}`)
  const { data: ragNodeReservation, error: ragNodeReservationError } = await localAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,provider,embedding_tokens,provider_request_ids')
    .eq('org_id', localOrgId)
    .eq('provider', 'local')
    .like('run_id', `${ragNodeExecutionId}:%`)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (ragNodeReservationError || ragNodeReservation?.status !== 'completed'
    || Number(ragNodeReservation.actual_tokens) !== 25 || Number(ragNodeReservation.embedding_tokens) !== 10
    || !Array.isArray(ragNodeReservation.provider_request_ids) || ragNodeReservation.provider_request_ids.length < 2) {
    throw new Error('RAG workflow node did not reconcile embedding and completion usage/request IDs through the shared budget ledger')
  }

  const failingCompletionWorkflowId = await createActiveWorkflow(`E2E OpenAI Completion Failure ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'completion-failure', type: 'openai_completion', position: { x: 300, y: 0 }, data: {
        model: 'gpt-4o-mini', prompt: 'provider-error', maxTokens: 32, temperature: 0,
      } },
    ],
    edges: [{ id: 'trigger-completion-failure', source: 'trigger', target: 'completion-failure' }],
    variables: [],
  })
  const failingCompletionStart = await request(`/api/v1/workflows/${failingCompletionWorkflowId}/execute`, {
    method: 'POST',
    headers: { 'Idempotency-Key': `phase1-completion-failure-${Date.now()}` },
    body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
  })
  const failingCompletionId = failingCompletionStart?.data?.executionId
  if (!failingCompletionId) throw new Error('Failing OpenAI completion node did not create an execution')
  let failingCompletionStatus = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${failingCompletionId}`)
    failingCompletionStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(failingCompletionStatus)) break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (failingCompletionStatus !== 'failed') throw new Error('OpenAI completion provider failure did not fail the workflow')
  const { data: failingCompletionReservation, error: failingCompletionReservationError } = await localAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,reserved_tokens,provider')
    .eq('org_id', localOrgId)
    .eq('provider', 'local')
    .like('run_id', `${failingCompletionId}:%`)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (failingCompletionReservationError || failingCompletionReservation?.status !== 'failed'
    || failingCompletionReservation.actual_tokens !== null || Number(failingCompletionReservation.reserved_tokens) < 1) {
    throw new Error('Failed OpenAI completion node did not retain its conservative reservation')
  }

  const failingRagWorkflowId = await createActiveWorkflow(`E2E RAG Node Failure ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'rag-failure', type: 'rag_query', position: { x: 300, y: 0 }, data: {
        query: 'provider-error', topK: 5, minScore: 0, model: 'gpt-4o-mini',
      } },
    ],
    edges: [{ id: 'trigger-rag-failure', source: 'trigger', target: 'rag-failure' }],
    variables: [],
  })
  const failingRagStart = await request(`/api/v1/workflows/${failingRagWorkflowId}/execute`, {
    method: 'POST',
    headers: { 'Idempotency-Key': `phase1-rag-failure-${Date.now()}` },
    body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
  })
  const failingRagId = failingRagStart?.data?.executionId
  if (!failingRagId) throw new Error('Failing RAG workflow node did not create an execution')
  let failingRagStatus = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${failingRagId}`)
    failingRagStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(failingRagStatus)) break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (failingRagStatus !== 'failed') throw new Error('RAG embedding provider failure did not fail the workflow')
  const { data: failingRagReservation, error: failingRagReservationError } = await localAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,reserved_tokens,provider')
    .eq('org_id', localOrgId)
    .eq('provider', 'local')
    .like('run_id', `${failingRagId}:%`)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (failingRagReservationError || failingRagReservation?.status !== 'failed'
    || failingRagReservation.actual_tokens !== null || Number(failingRagReservation.reserved_tokens) < 1) {
    throw new Error('Failed RAG workflow node did not retain its conservative reservation')
  }

  const failingAiNodeWorkflowId = await createActiveWorkflow(`E2E AI Node Provider Failure ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'ai-node-failure', type: 'ai_agent', position: { x: 300, y: 0 }, data: {
        provider: 'local', model: 'phase1-instrumented-model', userMessage: 'provider-error', maxTokens: 32, temperature: 0,
      } },
    ],
    edges: [{ id: 'trigger-ai-failure', source: 'trigger', target: 'ai-node-failure' }],
    variables: [],
  })
  const failingAiNodeStart = await request(`/api/v1/workflows/${failingAiNodeWorkflowId}/execute`, {
    method: 'POST',
    headers: { 'Idempotency-Key': `phase1-ai-node-failure-${Date.now()}` },
    body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
  })
  const failingAiNodeExecutionId = failingAiNodeStart?.data?.executionId
  if (!failingAiNodeExecutionId) throw new Error('Failing AI workflow node did not create an execution')
  let failingAiNodeStatus = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${failingAiNodeExecutionId}`)
    failingAiNodeStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(failingAiNodeStatus)) break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (failingAiNodeStatus !== 'failed') throw new Error(`Failed AI workflow node did not fail its execution: ${failingAiNodeStatus}`)
  const { data: failingAiNodeReservation, error: failingAiNodeReservationError } = await localAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,reserved_tokens')
    .eq('org_id', localOrgId)
    .like('run_id', `${failingAiNodeExecutionId}:%`)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (failingAiNodeReservationError || failingAiNodeReservation?.status !== 'failed'
    || failingAiNodeReservation.actual_tokens !== null || Number(failingAiNodeReservation.reserved_tokens) < 1) {
    throw new Error('Failed workflow AI node did not retain its conservative reservation')
  }

  // Exercise the custom-connector AI-aware execution path against the
  // explicitly configured local provider. The fixture is inserted directly
  // into the disposable local database because the public connector editor
  // correctly rejects private/loopback destinations.
  const customConnectorId = `cc-phase1-local-${Date.now()}`
  const { error: customConnectorInsertError } = await localAdmin.from('custom_connectors').insert({
    id: customConnectorId,
    org_id: localOrgId,
    name: 'Phase 1 local AI test connector',
    key: `phase1_local_ai_${Date.now()}`,
    description: 'Disposable local-only test fixture',
    base_url: 'http://127.0.0.1:4010/v1/',
    auth_type: 'none',
    operations: [{ key: 'chat_completion', method: 'POST', path: 'chat/completions' }],
    status: 'published',
    created_by: primary.user.id,
  })
  if (customConnectorInsertError) throw new Error(`Could not create disposable custom AI connector: ${customConnectorInsertError.message}`)
  customConnectorIds.push(customConnectorId)

  const credentialResponse = await request('/api/v1/credentials', {
    token: primary.token,
    method: 'POST',
    body: JSON.stringify({
      projectId,
      integrationId: 'openai',
      name: 'Phase 1 local AI integration test',
      authType: 'api_key',
      data: { apiKey: 'phase1-local-instrumented-key' },
    }),
  })
  const integrationCredentialId = credentialResponse?.data?.id
  if (!integrationCredentialId) throw new Error('Could not create disposable managed OpenAI integration credential')
  credentialIds.push(integrationCredentialId)
  const integrationInput = {
    model: 'gpt-4o-mini',
    messages: [{ role: 'user', content: 'Verify managed integration budget enforcement.' }],
    max_tokens: 32,
  }
  const integrationResult = await request('/api/v1/integrations/openai/execute', {
    token: primary.token,
    method: 'POST',
    body: JSON.stringify({ credentialId: integrationCredentialId, operation: 'chat_completion', input: integrationInput }),
  })
  if (!integrationResult?.success || typeof integrationResult?.data?.text !== 'string') {
    throw new Error('Managed OpenAI integration did not complete against the local instrumented provider')
  }
  const { data: integrationReservation, error: integrationReservationError } = await localAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,provider,provider_request_ids')
    .eq('org_id', localOrgId)
    .eq('provider', 'local')
    .like('run_id', 'integration-ai:%')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (integrationReservationError || integrationReservation?.status !== 'completed'
    || Number(integrationReservation.actual_tokens) !== 15
    || !Array.isArray(integrationReservation.provider_request_ids)
    || !integrationReservation.provider_request_ids.some(id => String(id).startsWith('phase1-local-provider-'))) {
    throw new Error('Managed OpenAI integration did not persist actual usage and provider request attribution')
  }

  const embeddingIntegration = await request('/api/v1/integrations/openai/execute', {
    token: primary.token,
    method: 'POST',
    body: JSON.stringify({
      credentialId: integrationCredentialId,
      operation: 'embedding',
      input: { model: 'text-embedding-3-small', input: 'Verify managed embedding integration budget.' },
    }),
  })
  if (!embeddingIntegration?.success || !Array.isArray(embeddingIntegration?.data?.embedding)) {
    throw new Error('Managed OpenAI embedding integration did not complete against the local instrumented provider')
  }
  const { data: embeddingIntegrationReservation, error: embeddingIntegrationReservationError } = await localAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,provider,provider_request_ids')
    .eq('org_id', localOrgId)
    .eq('provider', 'local')
    .like('run_id', 'integration-ai:%')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (embeddingIntegrationReservationError || embeddingIntegrationReservation?.status !== 'completed'
    || Number(embeddingIntegrationReservation.actual_tokens) !== 10
    || !Array.isArray(embeddingIntegrationReservation.provider_request_ids)
    || !embeddingIntegrationReservation.provider_request_ids.some(id => String(id).startsWith('phase1-local-provider-'))) {
    throw new Error('Managed OpenAI embedding integration did not persist actual usage and provider request attribution')
  }
  const failedIntegration = await request('/api/v1/integrations/openai/execute', {
    token: primary.token,
    method: 'POST',
    expectedStatus: 500,
    body: JSON.stringify({
      credentialId: integrationCredentialId,
      operation: 'chat_completion',
      input: { ...integrationInput, messages: [{ role: 'user', content: 'provider-error' }] },
    }),
  })
  if (failedIntegration?.success !== false) throw new Error('Managed OpenAI integration provider failure was not surfaced')
  const { data: failedIntegrationReservation, error: failedIntegrationReservationError } = await localAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,reserved_tokens,provider')
    .eq('org_id', localOrgId)
    .eq('provider', 'local')
    .like('run_id', 'integration-ai:%')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (failedIntegrationReservationError || failedIntegrationReservation?.status !== 'failed'
    || failedIntegrationReservation.actual_tokens !== null
    || Number(failedIntegrationReservation.reserved_tokens) < 1) {
    throw new Error('Managed OpenAI integration failure did not retain its conservative reservation')
  }
  const customAiWorkflowId = await createActiveWorkflow(`E2E Custom Connector AI Budget ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'custom-ai', type: 'custom_connector', position: { x: 300, y: 0 }, data: {
        connectorId: customConnectorId,
        operation: 'chat_completion',
        input: { model: 'phase1-instrumented-model', messages: [{ role: 'user', content: 'Verify custom connector AI budget.' }], max_tokens: 32 },
      } },
    ],
    edges: [{ id: 'trigger-custom-ai', source: 'trigger', target: 'custom-ai' }],
    variables: [],
  })
  const customAiStart = await request(`/api/v1/workflows/${customAiWorkflowId}/execute`, {
    method: 'POST',
    headers: { 'Idempotency-Key': `phase1-custom-ai-${Date.now()}` },
    body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
  })
  const customAiExecutionId = customAiStart?.data?.executionId
  if (!customAiExecutionId) throw new Error('Custom connector AI workflow did not create an execution')
  let customAiStatus = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${customAiExecutionId}`)
    customAiStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(customAiStatus)) break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (customAiStatus !== 'completed') throw new Error(`Custom connector AI workflow did not complete: ${customAiStatus}`)
  const { data: customAiReservation, error: customAiReservationError } = await localAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,provider,provider_request_ids')
    .eq('org_id', localOrgId)
    .like('run_id', 'custom-connector-ai:%')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (customAiReservationError || customAiReservation?.status !== 'completed'
    || Number(customAiReservation.actual_tokens) !== 15 || customAiReservation.provider !== 'local'
    || !Array.isArray(customAiReservation.provider_request_ids)
    || !customAiReservation.provider_request_ids.some(id => String(id).startsWith('phase1-local-provider-'))) {
    throw new Error('Custom connector AI path bypassed shared budget reservation, usage finalization, or request attribution')
  }

  const failingCustomAiWorkflowId = await createActiveWorkflow(`E2E Custom Connector AI Failure ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'custom-ai-failure', type: 'custom_connector', position: { x: 300, y: 0 }, data: {
        connectorId: customConnectorId,
        operation: 'chat_completion',
        input: { model: 'phase1-instrumented-model', messages: [{ role: 'user', content: 'provider-error' }], max_tokens: 32 },
      } },
    ],
    edges: [{ id: 'trigger-custom-ai-failure', source: 'trigger', target: 'custom-ai-failure' }],
    variables: [],
  })
  const failingCustomStart = await request(`/api/v1/workflows/${failingCustomAiWorkflowId}/execute`, {
    method: 'POST',
    headers: { 'Idempotency-Key': `phase1-custom-ai-failure-${Date.now()}` },
    body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
  })
  const failingCustomExecutionId = failingCustomStart?.data?.executionId
  if (!failingCustomExecutionId) throw new Error('Failing custom connector AI workflow did not create an execution')
  let failingCustomStatus = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${failingCustomExecutionId}`)
    failingCustomStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(failingCustomStatus)) break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (failingCustomStatus !== 'failed') throw new Error(`Custom connector AI provider failure did not fail the workflow: ${failingCustomStatus}`)
  const { data: failingCustomReservation, error: failingCustomReservationError } = await localAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,reserved_tokens,provider')
    .eq('org_id', localOrgId)
    .eq('provider', 'local')
    .like('run_id', 'custom-connector-ai:%')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (failingCustomReservationError || failingCustomReservation?.status !== 'failed'
    || failingCustomReservation.actual_tokens !== null || Number(failingCustomReservation.reserved_tokens) < 1) {
    throw new Error('Custom connector AI failure did not retain its conservative budget reservation')
  }

  // Provider errors must not release a reservation: the provider may have
  // accepted and billed the request before the application received the error.
  const ragFailure = await request('/api/v1/ai/rag/query', {
    token: primary.token,
    method: 'POST',
    expectedStatus: 500,
    body: JSON.stringify({ projectId, query: 'provider-error' }),
  })
  if (ragFailure?.success !== false) throw new Error('Instrumented RAG provider error was not surfaced')
  await assertFailedReservation('rag')

  const generationFailure = await request('/api/v1/ai/workflows/generate', {
    token: primary.token,
    method: 'POST',
    expectedStatus: 500,
    body: JSON.stringify({ projectId, description: 'provider-error' }),
  })
  if (generationFailure?.success !== false) throw new Error('Instrumented workflow generation provider error was not surfaced')
  await assertFailedReservation('workflow-generate')

  const ingestionFailure = await request('/api/v1/knowledge-base', {
    token: primary.token,
    method: 'POST',
    expectedStatus: 500,
    body: JSON.stringify({
      projectId,
      source: 'text',
      sourcePath: 'phase1/provider-error.txt',
      content: 'provider-error',
    }),
  })
  if (ingestionFailure?.success !== false) throw new Error('Instrumented knowledge-base embedding error was not surfaced')
  await assertFailedReservation('knowledge-base-ingest')

  const before = fakeLlmCalls
  const completed = await request('/api/v1/ai/agent/run', {
    token: primary.token,
    method: 'POST',
    body: JSON.stringify({
      provider: 'local',
      model: 'phase1-instrumented-model',
      userMessage: 'Return a short confirmation.',
      maxTokens: 32,
      maxIterations: 1,
    }),
  })
  const runId = completed?.data?.runId
  if (!runId || completed?.data?.totalTokens?.totalTokens !== 15) {
    throw new Error('Instrumented AI agent run did not return the expected provider usage')
  }
  const { data: reservation, error: reservationError } = await localAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,input_tokens,output_tokens,provider_request_ids,reserved_tokens')
    .eq('org_id', localOrgId).eq('run_id', runId).maybeSingle()
  if (reservationError || !reservation) throw new Error('Instrumented AI agent run did not persist its budget reservation')
  if (reservation.status !== 'completed' || Number(reservation.actual_tokens) !== 15
    || Number(reservation.input_tokens) !== 10 || Number(reservation.output_tokens) !== 5
    || !Array.isArray(reservation.provider_request_ids)
    || !reservation.provider_request_ids.some(id => String(id).startsWith('phase1-local-provider-'))) {
    throw new Error('Instrumented AI agent run did not finalize actual usage and provider request attribution')
  }
  if (fakeLlmCalls !== before + 1) throw new Error('Expected exactly one instrumented AI agent provider request')

  const callsBeforeProviderFailure = fakeLlmCalls
  const providerFailure = await request('/api/v1/ai/agent/run', {
    token: primary.token,
    method: 'POST',
    expectedStatus: 500,
    body: JSON.stringify({
      provider: 'local',
      model: 'phase1-instrumented-model',
      userMessage: 'provider-error',
      maxTokens: 32,
      maxIterations: 1,
    }),
  })
  if (providerFailure?.success !== false || fakeLlmCalls !== callsBeforeProviderFailure + 1) {
    throw new Error('Instrumented AI agent provider failure did not reach and fail the AI execution path')
  }
  const { data: failedRun, error: failedRunError } = await localAdmin.from('agent_runs')
    .select('id,status').eq('org_id', localOrgId).eq('user_id', primary.user.id)
    .eq('status', 'failed').order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (failedRunError || !failedRun?.id) throw new Error('Failed instrumented AI agent run was not persisted')
  const { data: failedReservation, error: failedReservationError } = await localAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,reserved_tokens').eq('org_id', localOrgId).eq('run_id', failedRun.id).maybeSingle()
  if (failedReservationError || failedReservation?.status !== 'failed'
    || failedReservation.actual_tokens !== null || Number(failedReservation.reserved_tokens) < 1) {
    throw new Error('Failed AI agent provider request did not retain its conservative budget reservation')
  }

  const { error: limitError } = await localAdmin.from('org_ai_budgets')
    .update({ daily_token_limit: 1000 }).eq('org_id', localOrgId)
  if (limitError) throw new Error('Could not set a restrictive disposable AI budget for the enforcement test: ' + limitError.message)
  const callsBeforeDeniedRun = fakeLlmCalls
  const denied = await request('/api/v1/ai/agent/run', {
    token: primary.token,
    method: 'POST',
    expectedStatus: 403,
    body: JSON.stringify({
      provider: 'local',
      model: 'phase1-instrumented-model',
      userMessage: 'This request must be blocked before provider execution.',
      maxTokens: 32,
      maxIterations: 1,
    }),
  })
  if (denied?.success !== false || fakeLlmCalls !== callsBeforeDeniedRun) {
    throw new Error('AI budget denial did not block the provider call before outbound execution')
  }

  const deniedRoutes = [
    ['/api/v1/ai/rag/query', { projectId, query: 'budget must block this RAG request' }],
    ['/api/v1/ai/workflows/generate', { projectId, description: 'budget must block this generation request' }],
    ['/api/v1/ai/workflows/explain', { projectId, workflowId }],
    ['/api/v1/ai/executions/debug', { executionId }],
    ['/api/v1/knowledge-base', { projectId, source: 'text', sourcePath: 'phase1/budget-denial.txt', content: 'budget must block this ingestion' }],
    ['/api/v1/integrations/openai/execute', { credentialId: integrationCredentialId, operation: 'chat_completion', input: integrationInput }],
    ['/api/v1/integrations/openai/execute', { credentialId: integrationCredentialId, operation: 'embedding', input: { model: 'text-embedding-3-small', input: 'budget must block this embedding' } }],
  ]
  for (const [route, body] of deniedRoutes) {
    const response = await request(route, { token: primary.token, method: 'POST', expectedStatus: 403, body: JSON.stringify(body) })
    if (response?.success !== false) throw new Error(`AI budget exhaustion did not deny ${route}`)
  }
  if (fakeLlmCalls !== callsBeforeDeniedRun) throw new Error('An AI route called the provider after budget exhaustion')
  const deniedCustomStart = await request(`/api/v1/workflows/${customAiWorkflowId}/execute`, {
    method: 'POST',
    headers: { 'Idempotency-Key': `phase1-custom-ai-denied-${Date.now()}` },
    body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
  })
  const deniedCustomExecutionId = deniedCustomStart?.data?.executionId
  if (!deniedCustomExecutionId) throw new Error('Budget-denied custom connector AI workflow did not create an execution')
  let deniedCustomStatus = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${deniedCustomExecutionId}`)
    deniedCustomStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(deniedCustomStatus)) break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (deniedCustomStatus !== 'failed' || fakeLlmCalls !== callsBeforeDeniedRun) {
    throw new Error('Custom connector AI path bypassed organization budget exhaustion')
  }
  if (fakeLlmReservationChecks === 0 || fakeLlmCallsWithoutReservation !== 0) {
    throw new Error(`Observed ${fakeLlmCallsWithoutReservation} provider calls without a durable pre-request AI budget reservation`)
  }
}

function waitFor(predicate, timeoutMs, description) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const check = () => {
      if (predicate()) return resolve()
      if (Date.now() - started >= timeoutMs) return reject(new Error(`Timed out waiting for ${description}`))
      setTimeout(check, 100)
    }
    check()
  })
}


try {
  const healthResponse = await fetch(`${root}/api/v1/health`)
  const health = await healthResponse.json().catch(() => null)
  if (!healthResponse.ok || health?.status !== 'healthy') {
    throw new Error(`Local application health check failed: HTTP ${healthResponse.status}, status ${health?.status || 'unknown'}`)
  }

  if (localBootstrap) await bootstrapLocalUsers()
  const primary = await login(email, password)
  accessToken = primary.token
  secondUser = await login(secondEmail, secondPassword)

  const projects = await request('/api/v1/projects?pageSize=100')
  let project = projects?.data?.data?.[0]
  if (!project) {
    const createdProject = await request('/api/v1/projects', { method: 'POST', body: JSON.stringify({ name: `E2E Project ${Date.now()}`, description: 'Temporary production E2E project' }) })
    project = createdProject?.data
    createdProjectId = project?.id || null
  }
  if (!project?.id) throw new Error('E2E account could not obtain a project')

  const workflow = await request('/api/v1/workflows', { method: 'POST', body: JSON.stringify({ projectId: project.id, name: `E2E Smoke ${Date.now()}`, description: 'Automated production smoke workflow' }) })
  workflowId = workflow?.data?.id
  if (workflowId) workflowIds.push(workflowId)
  if (!workflowId) throw new Error('Workflow creation did not return an id')

  const fetched = await request(`/api/v1/workflows/${workflowId}`)
  if (fetched?.data?.id !== workflowId) throw new Error('Workflow read-after-write failed')

  const validDefinition = {
    nodes: [{ id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} }],
    edges: [],
    variables: [],
  }
  await request(`/api/v1/workflows/${workflowId}`, { method: 'PUT', body: JSON.stringify({ name: fetched.data.name, definition: validDefinition, isActive: true, confirmPublish: true }) })
  await request(`/api/v1/workflows/${workflowId}/versions`)

  const executionKey = `phase1-e2e-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const executionBody = JSON.stringify({ triggerType: 'api', triggerData: { smoke: true } })
  const execution = await request(`/api/v1/workflows/${workflowId}/execute`, { method: 'POST', headers: { 'Idempotency-Key': executionKey }, body: executionBody })
  const executionId = execution?.data?.executionId
  if (!executionId) throw new Error('Execution did not return an id')
  const duplicate = await request(`/api/v1/workflows/${workflowId}/execute`, { method: 'POST', headers: { 'Idempotency-Key': executionKey }, body: executionBody })
  if (duplicate?.data?.executionId !== executionId) throw new Error('Duplicate execution request did not converge to the original execution')
  const conflict = await request(`/api/v1/workflows/${workflowId}/execute`, {
    method: 'POST', headers: { 'Idempotency-Key': executionKey },
    body: JSON.stringify({ triggerType: 'api', triggerData: { smoke: 'different-payload' } }), expectedStatus: 409,
  })
  if (conflict?.success !== false) throw new Error('Reusing an idempotency key with a different payload was not rejected')

  let finalStatus = null
  for (let i = 0; i < 30; i += 1) {
    const detail = await request(`/api/v1/executions/${executionId}`)
    finalStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(finalStatus)) break
    await new Promise(r => setTimeout(r, 1000))
  }
  if (finalStatus !== 'completed') throw new Error(`Production E2E execution did not complete successfully: ${finalStatus}`)

  // Exercise the real parent/child queue lanes at the configured maximum
  // nesting depth, then prove a fourth nested level is rejected.
  async function createActiveWorkflow(name, definition) {
    const created = await request('/api/v1/workflows', {
      method: 'POST',
      body: JSON.stringify({ projectId: project.id, name, description: 'Temporary nested-workflow Phase 1 runtime test' }),
    })
    const id = created?.data?.id
    if (!id) throw new Error(`Could not create nested-workflow test workflow: ${name}`)
    workflowIds.push(id)
    const current = await request(`/api/v1/workflows/${id}`)
    await request(`/api/v1/workflows/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ name: current.data.name, definition, isActive: true, confirmPublish: true }),
    })
    return id
  }

  const branchWorkflowId = await createActiveWorkflow(`E2E Branch Checkpoint ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'condition', type: 'condition', position: { x: 300, y: 0 }, data: { condition: 'true' } },
      { id: 'selected', type: 'formula', position: { x: 600, y: -100 }, data: { expression: '1 + 1' } },
      { id: 'not-selected', type: 'formula', position: { x: 600, y: 100 }, data: { expression: '(' } },
    ],
    edges: [
      { id: 'trigger-condition', source: 'trigger', target: 'condition' },
      { id: 'condition-true', source: 'condition', target: 'selected', sourceHandle: 'true' },
      { id: 'condition-false', source: 'condition', target: 'not-selected', sourceHandle: 'false' },
    ],
    variables: [],
  })
  const reloadedBranchWorkflow = await request(`/api/v1/workflows/${branchWorkflowId}`)
  if (reloadedBranchWorkflow?.data?.definition?.nodes?.length !== 4
    || reloadedBranchWorkflow.data.definition.edges?.length !== 3
    || reloadedBranchWorkflow.data.definition.nodes.find(node => node.id === 'not-selected')?.data?.expression !== '(') {
    throw new Error('Canvas workflow graph or node data did not persist correctly after a server reload')
  }
  const branchStart = await request(`/api/v1/workflows/${branchWorkflowId}/execute`, {
    method: 'POST',
    headers: { 'Idempotency-Key': `phase1-branch-${Date.now()}` },
    body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
  })
  const branchExecutionId = branchStart?.data?.executionId
  if (!branchExecutionId) throw new Error('Branch checkpoint workflow did not create an execution')
  let branchStatus = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${branchExecutionId}`)
    branchStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(branchStatus)) break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (branchStatus !== 'completed') throw new Error(`Branch checkpoint workflow did not complete: ${branchStatus}`)
  const branchLogs = await request(`/api/v1/executions/${branchExecutionId}/logs?limit=200`)
  const branchRows = branchLogs?.data?.data || []
  const conditionRow = branchRows.find(row => row.node_id === 'condition')
  const selectedRow = branchRows.find(row => row.node_id === 'selected')
  const skippedRow = branchRows.find(row => row.node_id === 'not-selected')
  if (conditionRow?.status !== 'success' || conditionRow.output?.branch !== 'true'
    || selectedRow?.status !== 'success' || skippedRow?.status !== 'skipped'
    || skippedRow.error?.code !== 'BRANCH_NOT_SELECTED') {
    throw new Error('Branch decision, selected node output, or skipped-node reason was not persisted consistently')
  }

  const replayWithoutConfirmation = await request(`/api/v1/executions/${branchExecutionId}/replay`, {
    method: 'POST',
    expectedStatus: 400,
    body: JSON.stringify({}),
  })
  if (replayWithoutConfirmation?.success !== false) throw new Error('Replay started without explicit side-effect acknowledgement')
  const replayRequestKey = `e2e-replay-${crypto.randomUUID()}`
  const replayWithConfirmation = await request(`/api/v1/executions/${branchExecutionId}/replay`, {
    method: 'POST',
    headers: { 'Idempotency-Key': replayRequestKey },
    body: JSON.stringify({ confirmSideEffects: true }),
  })
  const replayExecutionId = replayWithConfirmation?.data?.executionId
  if (!replayExecutionId || replayExecutionId === branchExecutionId) throw new Error('Confirmed replay did not create a distinct execution')
  const repeatedReplay = await request(`/api/v1/executions/${branchExecutionId}/replay`, {
    method: 'POST',
    headers: { 'Idempotency-Key': replayRequestKey },
    body: JSON.stringify({ confirmSideEffects: true }),
  })
  if (repeatedReplay?.data?.executionId !== replayExecutionId) {
    throw new Error('Repeated full replay request did not return the original execution')
  }
  let replayStatus = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${replayExecutionId}`)
    replayStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(replayStatus)) break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (replayStatus !== 'completed') throw new Error(`Confirmed safe-fixture replay did not complete: ${replayStatus}`)
  const replayLogs = await request(`/api/v1/executions/${replayExecutionId}/logs?limit=200`)
  const replayRows = replayLogs?.data?.data || []
  const replayCondition = replayRows.find(row => row.node_id === 'condition')
  const replaySelected = replayRows.find(row => row.node_id === 'selected')
  const replaySkipped = replayRows.find(row => row.node_id === 'not-selected')
  if (replayCondition?.status !== 'success' || replayCondition.output?.branch !== 'true'
    || replaySelected?.status !== 'success'
    || replaySkipped?.status !== 'skipped'
    || replaySkipped.error?.code !== 'BRANCH_NOT_SELECTED') {
    throw new Error('Confirmed replay did not preserve the recorded branch decision and skipped-step outcome')
  }

  // A deterministic failed pure-computation node can be retried from the
  // start. The new row must reference the original snapshot and retain its
  // timeout, while retry of ambiguous or completed side-effect nodes remains
  // blocked by the retry policy.
  const failedRetryWorkflowId = await createActiveWorkflow(`E2E Failed Pure Node Retry ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'broken-formula', type: 'formula', position: { x: 300, y: 0 }, data: { expression: '(' } },
    ],
    edges: [{ id: 'trigger-broken-formula', source: 'trigger', target: 'broken-formula' }],
    variables: [],
  })
  const failedStart = await request(`/api/v1/workflows/${failedRetryWorkflowId}/execute`, {
    method: 'POST',
    body: JSON.stringify({ triggerType: 'api', triggerData: {}, timeoutMs: 45_000 }),
  })
  const failedExecutionId = failedStart?.data?.executionId
  if (!failedExecutionId) throw new Error('Failed-node retry fixture did not create its initial execution')
  let failedStatus = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${failedExecutionId}`)
    failedStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(failedStatus)) break
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  if (failedStatus !== 'failed') throw new Error(`Deterministic failed-node fixture did not fail: ${failedStatus}`)
  const failedNodes = await request(`/api/v1/executions/${failedExecutionId}/logs?limit=50`)
  if (!(failedNodes?.data?.data || []).some(row => row.node_id === 'broken-formula' && row.status === 'error')) {
    throw new Error('Failed-node fixture did not persist its error checkpoint')
  }
  const retryResponse = await request(`/api/v1/executions/${failedExecutionId}/retry`, { method: 'POST' })
  const retriedExecutionId = retryResponse?.data?.executionId
  if (!retriedExecutionId || retriedExecutionId === failedExecutionId) {
    throw new Error('Retry of deterministic pure-node failure did not create a new execution')
  }
  const retriedDetail = await request(`/api/v1/executions/${retriedExecutionId}`)
  if (retriedDetail?.data?.replay_of !== failedExecutionId || Number(retriedDetail?.data?.timeout_ms) !== 45_000) {
    throw new Error('Failed-node retry lost its source lineage or persisted execution timeout')
  }
  let retriedStatus = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${retriedExecutionId}`)
    retriedStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(retriedStatus)) break
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  if (retriedStatus !== 'failed') throw new Error('Failed pure-node retry did not preserve its deterministic failure outcome')

  // Exercise RSS discovery and dispatch through the persisted trigger row,
  // real startExecution path and running worker. The poller receives a
  // deterministic credentialless provider so this test has no public-feed
  // network dependency.
  if (!localAdmin) throw new Error('RSS trigger verification requires the local service-role database client')
  const rssEventId = `e2e-rss-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const rssWorkflowId = await createActiveWorkflow(`E2E Persisted RSS Trigger ${Date.now()}`, {
    nodes: [{ id: 'rss', type: 'rss_trigger', position: { x: 0, y: 0 }, data: { feedUrl: 'https://example.com/feed.xml', pollIntervalSeconds: 300 } }],
    edges: [],
    variables: [],
  })
  const { data: rssSubscription, error: rssSubscriptionError } = await localAdmin
    .from('workflow_event_triggers')
    .select('id,enabled,integration,event,cursor')
    .eq('workflow_id', rssWorkflowId)
    .eq('node_id', 'rss')
    .maybeSingle()
  if (rssSubscriptionError) throw new Error(`Could not inspect persisted RSS subscription: ${rssSubscriptionError.message}`)
  if (!rssSubscription || rssSubscription.enabled !== true || rssSubscription.integration !== 'rss' || rssSubscription.event !== 'new_item') {
    throw new Error('Persisted rss_trigger workflow did not register an enabled RSS subscription')
  }
  const rssTriggerId = String(rssSubscription.id)
  const resetRssCursor = async () => {
    const { error } = await localAdmin.from('workflow_event_triggers')
      .update({ cursor: { lastEventId: 'baseline' }, next_poll_at: new Date().toISOString(), claimed_at: null, claimed_for: null, claim_token: null })
      .eq('id', rssTriggerId)
    if (error) throw new Error(`Could not make RSS subscription due for the E2E poll: ${error.message}`)
  }
  const pollRssWithDeterministicProvider = () => new Promise((resolve, reject) => {
    const child = spawn('bun', ['run', 'scripts/e2e-rss-trigger-poll.ts', rssTriggerId, rssEventId], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    const killTimer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`RSS poller E2E child process did not exit within 120s: ${stderr.slice(-1000)}`))
    }, 120_000)
    child.once('error', error => { clearTimeout(killTimer); reject(error) })
    child.once('close', code => {
      clearTimeout(killTimer)
      return code === 0
        ? resolve(stdout.trim())
        : reject(new Error(`RSS poller E2E child process exited ${code}: ${stderr.slice(-1000)}`))
    })
  })
  await resetRssCursor()
  const rssStartedAt = new Date(Date.now() - 1000).toISOString()
  await pollRssWithDeterministicProvider()
  const { data: rssRuns, error: rssRunsError } = await localAdmin.from('executions')
    .select('id,status,created_at')
    .eq('workflow_id', rssWorkflowId)
    .eq('triggered_by', 'event')
    .gte('created_at', rssStartedAt)
    .order('created_at', { ascending: false })
    .limit(5)
  if (rssRunsError) throw new Error(`Could not inspect persisted RSS executions: ${rssRunsError.message}`)
  if (!rssRuns?.length) throw new Error('RSS poller persisted a checkpoint without creating a workflow execution')
  const rssExecutionId = String(rssRuns[0].id)
  let rssStatus = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${rssExecutionId}`)
    rssStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(rssStatus)) break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (rssStatus !== 'completed') throw new Error(`Persisted RSS trigger execution did not complete: ${rssStatus}`)
  const rssLogs = await request(`/api/v1/executions/${rssExecutionId}/logs?limit=200`)
  if (rssLogs?.success !== true || !Array.isArray(rssLogs?.data?.data) || !rssLogs?.data?.pagination) {
    throw new Error('RSS execution logs API returned an unexpected response shape')
  }
  const rssNode = rssLogs.data.data.find(row => row.node_type === 'rss_trigger')
  if (rssNode?.status !== 'success' || rssNode.output?.guid !== rssEventId) {
    throw new Error('Persisted rss_trigger node did not receive the poller event payload')
  }
  // Rewind the test cursor to simulate delivery after a lost worker response.
  // The stable event key must converge on the existing execution.
  await resetRssCursor()
  await pollRssWithDeterministicProvider()
  const { count: rssExecutionCount, error: rssCountError } = await localAdmin.from('executions')
    .select('id', { count: 'exact', head: true })
    .eq('workflow_id', rssWorkflowId)
    .eq('triggered_by', 'event')
  if (rssCountError) throw new Error(`Could not count persisted RSS executions: ${rssCountError.message}`)
  if (rssExecutionCount !== 1) throw new Error(`Duplicate RSS delivery created ${rssExecutionCount} executions instead of reusing the first`)

  // Verify payment webhook signatures, provider normalization, persisted
  // workflow dispatch and duplicate delivery convergence through the real
  // public webhook ingress and running worker.
  const paymentFixtures = [
    {
      provider: 'paystack',
      signingSecret: `e2e-paystack-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      body: { event: 'charge.success', data: { id: 8172001, reference: 'e2e-paystack-ref', amount: 250000, currency: 'ngn', customer: { email: 'payer@example.com' } } },
      expected: { eventType: 'charge.success', amountUnit: 'minor', currency: 'NGN', reference: 'e2e-paystack-ref' },
    },
    {
      provider: 'paystack',
      signingSecret: `e2e-paystack-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      body: { event: 'charge.success', data: { id: 8172001, reference: 'e2e-paystack-ref', amount: 250000, currency: 'ngn', customer: { email: 'payer@example.com' } } },
      expected: { eventType: 'charge.success', amountUnit: 'minor', currency: 'NGN', reference: 'e2e-paystack-ref' },
    },
    {
      provider: 'flutterwave',
      signingSecret: `e2e-flutterwave-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      body: { event: 'charge.completed', data: { id: 8172002, tx_ref: 'e2e-flutterwave-ref', amount: 1500, currency: 'ngn', customer: { email: 'payer@example.com' } } },
      expected: { eventType: 'charge.completed', amountUnit: 'major', currency: 'NGN', reference: 'e2e-flutterwave-ref' },
    },
    {
      provider: 'stripe',
      signingSecret: `whsec_${crypto.randomBytes(32).toString('base64')}`,
      body: { id: 'evt_e2e_8172003', type: 'payment_intent.succeeded', data: { object: { id: 'pi_e2e_8172003', amount: 7800, currency: 'usd', receipt_email: 'stripe-payer@example.com' } } },
      expected: { eventType: 'payment_intent.succeeded', amountUnit: 'minor', currency: 'USD', reference: 'pi_e2e_8172003' },
    },
  ]
  const paymentEndpoints = []
  for (const [index, fixture] of paymentFixtures.entries()) {
    const paymentWorkflowId = await createActiveWorkflow(`E2E Persisted ${fixture.provider} Payment Trigger ${index} ${Date.now()}`, {
      nodes: [{ id: 'payment', type: 'payment_trigger', position: { x: 0, y: 0 }, data: { provider: fixture.provider } }],
      edges: [],
      variables: [],
    })
    const endpointPath = `e2e-payment-${fixture.provider}-${index}-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const endpoint = await request('/api/v1/webhooks', {
      method: 'POST',
      body: JSON.stringify({
        projectId: project.id, workflowId: paymentWorkflowId, path: endpointPath,
        provider: fixture.provider === 'stripe' ? 'generic' : fixture.provider,
        ...(fixture.provider === 'stripe' ? {} : { signingSecret: fixture.signingSecret }),
      }),
    })
    if (endpoint?.success !== true || !endpoint?.data?.id) {
      throw new Error(`Could not create persisted ${fixture.provider} payment endpoint`)
    }
    if (fixture.provider === 'stripe') {
      const { error } = await localAdmin.from('webhooks')
        .update({ integration_id: 'stripe', signature_type: 'stripe', secret: fixture.signingSecret, secret_encrypted: null })
        .eq('id', String(endpoint.data.id))
        .eq('project_id', project.id)
      if (error) throw new Error(`Could not configure isolated Stripe webhook fixture: ${error.message}`)
    }
    paymentEndpoints.push({ ...fixture, workflowId: paymentWorkflowId, path: endpointPath })
  }
  const sendPaymentEvent = async (fixture, validSignature) => {
    const body = JSON.stringify(fixture.body)
    const headers = { 'content-type': 'application/json' }
    if (fixture.provider === 'paystack') {
      const signature = crypto.createHmac('sha512', fixture.signingSecret).update(body).digest('hex')
      headers['x-paystack-signature'] = validSignature ? signature : 'invalid'
    } else if (fixture.provider === 'flutterwave') {
      headers['verif-hash'] = validSignature ? fixture.signingSecret : 'invalid'
    } else {
      const timestamp = String(Math.floor(Date.now() / 1000))
      const signature = crypto.createHmac('sha256', fixture.signingSecret).update(`${timestamp}.${body}`).digest('hex')
      headers['stripe-signature'] = validSignature ? `t=${timestamp},v1=${signature}` : `t=${timestamp},v1=invalid`
    }
    return fetch(`${root}/api/webhooks/${encodeURIComponent(fixture.path)}`, { method: 'POST', headers, body })
  }
  const invalidPaymentResponse = await sendPaymentEvent(paymentEndpoints[0], false)
  if (invalidPaymentResponse.status !== 401) {
    throw new Error(`Payment webhook accepted an invalid ${paymentEndpoints[0].provider} signature (${invalidPaymentResponse.status})`)
  }
  for (const fixture of paymentEndpoints) {
    const firstDelivery = await sendPaymentEvent(fixture, true)
    const duplicateDelivery = await sendPaymentEvent(fixture, true)
    if (!firstDelivery.ok || !duplicateDelivery.ok) {
      throw new Error(`Signed ${fixture.provider} payment webhook was not acknowledged on initial and duplicate delivery`)
    }
    let paymentExecutionId = null
    let paymentStatus = null
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const { data: runs, error: runsError } = await localAdmin.from('executions')
        .select('id,status')
        .eq('workflow_id', fixture.workflowId)
        .order('created_at', { ascending: false })
        .limit(5)
      if (runsError) throw new Error(`Could not inspect persisted ${fixture.provider} execution: ${runsError.message}`)
      if (runs?.length) {
        paymentExecutionId = String(runs[0].id)
        paymentStatus = String(runs[0].status)
        if (['completed', 'failed', 'timeout', 'cancelled'].includes(paymentStatus)) break
      }
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    if (!paymentExecutionId || paymentStatus !== 'completed') {
      throw new Error(`Persisted ${fixture.provider} payment workflow did not complete: ${paymentStatus}`)
    }
    const { count: paymentRunCount, error: paymentCountError } = await localAdmin.from('executions')
      .select('id', { count: 'exact', head: true })
      .eq('workflow_id', fixture.workflowId)
    if (paymentCountError || paymentRunCount !== 1) {
      throw new Error(`Duplicate ${fixture.provider} delivery created ${paymentRunCount} workflow executions`)
    }
    const paymentLogs = await request(`/api/v1/executions/${paymentExecutionId}/logs?limit=200`)
    if (paymentLogs?.success !== true || !Array.isArray(paymentLogs?.data?.data) || !paymentLogs?.data?.pagination) {
      throw new Error(`${fixture.provider} execution logs API returned an unexpected response shape`)
    }
    const paymentNode = paymentLogs.data.data.find(row => row.node_type === 'payment_trigger')
    if (paymentNode?.status !== 'success' || paymentNode.output?.provider !== fixture.provider ||
        paymentNode.output?.eventType !== fixture.expected.eventType ||
        paymentNode.output?.amountUnit !== fixture.expected.amountUnit ||
        paymentNode.output?.currency !== fixture.expected.currency ||
        paymentNode.output?.reference !== fixture.expected.reference) {
      throw new Error(`Persisted ${fixture.provider} payment_trigger output did not normalize the verified event`)
    }
  }

  // Drive a signed Resend email.received notice through recipient routing,
  // transient provider retry, generic webhook signature forwarding and native
  // email_trigger execution for two separate persisted workflows.
  const emailWorkflows = []
  const emailEndpointIds = []
  for (let index = 0; index < 2; index += 1) {
    const emailWorkflowId = await createActiveWorkflow(`E2E Persisted Email Trigger ${index} ${Date.now()}`, {
      nodes: [{ id: 'email', type: 'email_trigger', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
      variables: [],
    })
    const endpointPath = `e2e-email-${index}-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const endpoint = await request('/api/v1/webhooks', {
      method: 'POST',
      body: JSON.stringify({ projectId: project.id, workflowId: emailWorkflowId, path: endpointPath, provider: 'generic' }),
    })
    if (endpoint?.success !== true || !endpoint?.data?.id) throw new Error('Could not create a persisted email workflow endpoint')
    emailWorkflows.push(emailWorkflowId)
    emailEndpointIds.push(String(endpoint.data.id))
  }
  await new Promise((resolve, reject) => {
    const child = spawn('bun', ['run', 'scripts/e2e-email-trigger.ts', ...emailEndpointIds], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    killChildOnTimeout(child, 'Signed email ingress E2E', reject)
    child.once('error', reject)
    child.once('close', code => code === 0
      ? resolve()
      : reject(new Error(`Signed email ingress E2E child process exited ${code}: ${stderr.slice(-1000)}`)))
  })
  for (const emailWorkflowId of emailWorkflows) {
    const { data: emailRuns, error: emailRunsError } = await localAdmin.from('executions')
      .select('id,status')
      .eq('workflow_id', emailWorkflowId)
      .order('created_at', { ascending: false })
      .limit(2)
    if (emailRunsError) throw new Error(`Could not inspect persisted email execution: ${emailRunsError.message}`)
    if (emailRuns?.length !== 1) throw new Error(`Email trigger workflow created ${emailRuns?.length ?? 0} persisted executions`)
    const emailExecutionId = String(emailRuns[0].id)
    let emailStatus = String(emailRuns[0].status)
    for (let attempt = 0; attempt < 40 && !['completed', 'failed', 'timeout', 'cancelled'].includes(emailStatus); attempt += 1) {
      const detail = await request(`/api/v1/executions/${emailExecutionId}`)
      emailStatus = String(detail?.data?.status)
      if (!['completed', 'failed', 'timeout', 'cancelled'].includes(emailStatus)) await new Promise(resolve => setTimeout(resolve, 500))
    }
    if (emailStatus !== 'completed') throw new Error(`Persisted email trigger execution did not complete: ${emailStatus}`)
    const emailLogs = await request(`/api/v1/executions/${emailExecutionId}/logs?limit=200`)
    if (emailLogs?.success !== true || !Array.isArray(emailLogs?.data?.data) || !emailLogs?.data?.pagination) {
      throw new Error('Email execution logs API returned an unexpected response shape')
    }
    const emailNode = emailLogs.data.data.find(row => row.node_type === 'email_trigger')
    if (emailNode?.status !== 'success' || emailNode.output?.subject !== 'Persisted email trigger E2E' ||
        emailNode.output?.from !== 'ada@example.test' || emailNode.output?.messageId !== 'e2e-email-message-1') {
      throw new Error('Persisted email_trigger node did not receive the verified Resend message payload')
    }
  }

  // Exercise both durable native delivery paths with the running worker and
  // verify each ledger row points at its actual persisted workflow execution.
  const runTriggerDeliveryE2E = async (...args) => await new Promise((resolve, reject) => {
    const child = spawn('bun', ['run', 'scripts/e2e-workflow-trigger-delivery.ts', ...args], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    killChildOnTimeout(child, 'Durable workflow trigger E2E', reject)
    child.once('error', reject)
    child.once('close', code => code === 0
      ? resolve(console.log(stdout.trim()))
      : reject(new Error(`Durable workflow trigger E2E child process exited ${code}: ${stderr.slice(-1500)}`)))
  })
  const whatsappWorkflowId = await createActiveWorkflow(`E2E Durable WhatsApp Trigger ${Date.now()}`, {
    nodes: [{ id: 'whatsapp', type: 'whatsapp_trigger', position: { x: 0, y: 0 }, data: { phoneNumberId: 'e2e-phone-number' } }],
    edges: [],
    variables: [],
  })
  await runTriggerDeliveryE2E('whatsapp', whatsappWorkflowId, localOrgId, String(project.id))

  const errorSourceWorkflowId = await createActiveWorkflow(`E2E Durable Error Source ${Date.now()}`, {
    nodes: [{ id: 'manual', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} }],
    edges: [],
    variables: [],
  })
  const errorTargetWorkflowId = await createActiveWorkflow(`E2E Durable Error Target ${Date.now()}`, {
    nodes: [{ id: 'error', type: 'error_trigger', position: { x: 0, y: 0 }, data: {} }],
    edges: [],
    variables: [],
  })
  const { data: errorSource, error: errorSourceLookup } = await localAdmin.from('workflows')
    .select('definition,version').eq('id', errorSourceWorkflowId).single()
  if (errorSourceLookup || !errorSource) throw new Error(`Could not load native error-trigger source workflow: ${errorSourceLookup?.message ?? 'missing row'}`)
  const failedExecution = await localAdmin.from('executions').insert({
    id: `exec-${crypto.randomUUID()}`,
    workflow_id: errorSourceWorkflowId,
    project_id: project.id,
    status: 'failed',
    triggered_by: 'manual',
    workflow_version: errorSource.version,
    workflow_definition: errorSource.definition,
    error: { code: 'E2E_INJECTED_FAILURE', message: 'Intentional native error-trigger E2E failure' },
    finished_at: new Date().toISOString(),
    created_by: primary.user.id,
  }).select('id').single()
  if (failedExecution.error || !failedExecution.data?.id) {
    throw new Error(`Could not seed the disposable failed execution for native error-trigger E2E: ${failedExecution.error?.message ?? 'missing execution id'}`)
  }
  await runTriggerDeliveryE2E('error', errorTargetWorkflowId, localOrgId, String(project.id), String(failedExecution.data.id))

  const triggerOnly = () => ({
    nodes: [{ id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} }],
    edges: [],
    variables: [],
  })
  const callsChild = childId => ({
    nodes: [
      { id: 'trigger', type: 'subworkflow_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'child', type: 'sub_workflow', position: { x: 300, y: 0 }, data: { workflowId: childId } },
    ],
    edges: [{ id: 'trigger-child', source: 'trigger', target: 'child' }],
    variables: [],
  })
  // The org plan is lifted to enterprise at bootstrap (before any execution
  // runs) so the queue's cached per-org concurrency ceiling never blocks the
  // nested trees below; see the comment in bootstrapLocalUsers.
  const { error: planUpgradeError } = await localAdmin.from('organizations')
    .update({ plan: 'enterprise' })
    .eq('id', localOrgId)
  if (planUpgradeError) throw new Error(`Could not lift the plan cap for the nested-tree section: ${planUpgradeError.message}`)
  // Keep the leaf active long enough to prove independent depth-three trees
  // are executing concurrently, rather than merely completing eventually.
  const depth3 = await createActiveWorkflow(`E2E Nested Depth 3 ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'subworkflow_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'delay', type: 'delay', position: { x: 300, y: 0 }, data: { seconds: 12 } },
    ],
    edges: [{ id: 'trigger-delay', source: 'trigger', target: 'delay' }],
    variables: [],
  })
  const depth2 = await createActiveWorkflow(`E2E Nested Depth 2 ${Date.now()}`, callsChild(depth3))
  const depth1 = await createActiveWorkflow(`E2E Nested Depth 1 ${Date.now()}`, callsChild(depth2))
  const nestedRoot = await createActiveWorkflow(`E2E Nested Root ${Date.now()}`, callsChild(depth1))
  const nestedKey = `phase1-nested-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const startNestedParent = (key) => request(`/api/v1/workflows/${nestedRoot}/execute`, {
    method: 'POST',
    headers: { 'Idempotency-Key': key },
    body: JSON.stringify({ triggerType: 'api', triggerData: { nestedDepth: 3 } }),
  })
  // Launch two independent parents at once. Each waits on its own child chain;
  // the depth-isolated worker lanes must make progress without cross-parent
  // result leakage or starvation.
  const [nestedStart, concurrentNestedStart] = await Promise.all([
    startNestedParent(nestedKey),
    startNestedParent(`${nestedKey}-concurrent`),
  ])
  const nestedExecutionId = nestedStart?.data?.executionId
  const concurrentNestedExecutionId = concurrentNestedStart?.data?.executionId
  if (!nestedExecutionId || !concurrentNestedExecutionId || nestedExecutionId === concurrentNestedExecutionId) {
    throw new Error('Concurrent nested parent workflows did not create independent execution records')
  }
  if (!localAdmin) throw new Error('Nested queue concurrency verification requires the local service-role database client')
  const resolveNestedLeaf = async rootExecutionId => {
    let parentId = rootExecutionId
    let leaf = null
    const observedDepths = []
    for (let depth = 1; depth <= 3; depth += 1) {
      const { data: child, error: childError } = await localAdmin
        .from('executions')
        .select('id,status,trigger_data')
        .eq('project_id', project.id)
        .eq('parent_execution_id', parentId).eq('parent_node_id', 'child')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (childError) throw new Error(`Could not inspect depth-${depth} nested execution: ${childError.message}`)
      if (!child?.id) return null
      // trigger_data is sealed at rest when DATA_ENCRYPTION_KEY is set (as in CI), so the marker is only
      // readable in plaintext mode. The parent_* columns above already prove the chain position.
      const triggerData = child.trigger_data && typeof child.trigger_data === 'object' ? child.trigger_data : {}
      if (triggerData.__laylaflow_subflow_depth !== undefined && triggerData.__laylaflow_subflow_depth !== depth) {
        throw new Error(`Nested child was persisted with incorrect queue depth marker (expected ${depth}, received ${triggerData.__laylaflow_subflow_depth})`)
      }
      observedDepths.push(depth)
      leaf = child
      parentId = String(child.id)
    }
    return { ...leaf, observedDepths }
  }
  let concurrentLeavesObserved = false
  // The observation window must cover three queue hops per tree (each with
  // worker pickup + engine boot) BEFORE either leaf's 12-second in-process
  // delay is even visible. A 12s window measured from the root start call
  // usually closed before the leaves existed; 60s at 500ms cadence observes
  // the same strict assertion — both leaves running at the same instant —
  // across realistic hop latency. Status pairs are sampled so a failure
  // shows exactly what the two chains were doing instead of a bare miss.
  const leafStatusPairs = []
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const [firstLeaf, secondLeaf] = await Promise.all([
      resolveNestedLeaf(nestedExecutionId),
      resolveNestedLeaf(concurrentNestedExecutionId),
    ])
    leafStatusPairs.push(`${firstLeaf?.status || 'absent'}/${secondLeaf?.status || 'absent'}`)
    if (firstLeaf?.status === 'running' && secondLeaf?.status === 'running') {
      concurrentLeavesObserved = true
      break
    }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (!concurrentLeavesObserved) {
    const [rootA, rootB] = await Promise.all([
      request(`/api/v1/executions/${nestedExecutionId}`),
      request(`/api/v1/executions/${concurrentNestedExecutionId}`),
    ])
    const dumpChain = async rootExecutionId => {
      const parts = []
      let parentId = rootExecutionId
      for (let depth = 1; depth <= 3; depth += 1) {
        const { data: child } = await localAdmin.from('executions')
          .select('id, status, trigger_data')
          .eq('project_id', project.id)
          .eq('parent_execution_id', parentId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle()
        parts.push(`d${depth}=${child ? child.status : 'absent'}`)
        if (!child) break
        parentId = String(child.id)
      }
      return parts.join(' ')
    }
    const [chainA, chainB] = await Promise.all([dumpChain(nestedExecutionId), dumpChain(concurrentNestedExecutionId)])
    throw new Error(`Independent depth-three workflow trees never had both persisted leaf executions running concurrently (roots: ${rootA?.data?.status ?? 'unknown'}/${rootB?.data?.status ?? 'unknown'}; tree A ${chainA}; tree B ${chainB}; sampled leaf pairs: ${leafStatusPairs.filter((_, i) => i % 8 === 0).join(' ')})`)
  }
  const waitForNestedCompletion = async executionId => {
    let status = null
    for (let i = 0; i < 60; i += 1) {
      const detail = await request(`/api/v1/executions/${executionId}`)
      status = detail?.data?.status
      if (['completed', 'failed', 'timeout', 'cancelled'].includes(status)) break
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
    if (status !== 'completed') throw new Error(`Nested workflow did not complete at the supported depth of 3 (${executionId}): ${status}`)
    const logs = await request(`/api/v1/executions/${executionId}/logs?limit=200`)
    const childNode = (logs?.data?.data || []).find(row => row.node_type === 'sub_workflow')
    const childOutput = childNode?.output && typeof childNode.output === 'object' ? childNode.output : {}
    if (!childNode || childNode.status !== 'success' || childOutput.status !== 'completed' || typeof childOutput.childExecutionId !== 'string') {
      throw new Error(`Parent execution did not persist its successful child result and execution reference (${executionId})`)
    }
    const { data: persistedChild, error: persistedChildError } = await localAdmin.from('executions')
      .select('id,parent_execution_id,parent_node_id')
      .eq('id', childOutput.childExecutionId)
      .eq('project_id', project.id)
      .maybeSingle()
    if (persistedChildError) throw new Error(`Could not inspect persisted child execution linkage: ${persistedChildError.message}`)
    if (!persistedChild || persistedChild.parent_execution_id !== executionId || persistedChild.parent_node_id !== 'child') {
      throw new Error(`Persisted child execution has incorrect parent linkage (${childOutput.childExecutionId})`)
    }
    const childLogs = await request(`/api/v1/executions/${childOutput.childExecutionId}/logs?limit=200`)
    if (childLogs?.success !== true || !Array.isArray(childLogs?.data?.data) || !childLogs?.data?.pagination) {
      throw new Error(`Execution logs API returned an unexpected response shape for child ${childOutput.childExecutionId}`)
    }
    const triggerNode = childLogs.data.data.find(row => row.node_type === 'subworkflow_trigger')
    const triggerOutput = triggerNode?.output && typeof triggerNode.output === 'object' ? triggerNode.output : {}
    if (!triggerNode || triggerNode.status !== 'success' || triggerOutput.parentExecutionId !== executionId) {
      throw new Error(`Persisted child workflow did not execute its subworkflow_trigger with the parent execution id (${childOutput.childExecutionId})`)
    }
    return status
  }
  await Promise.all([
    waitForNestedCompletion(nestedExecutionId),
    waitForNestedCompletion(concurrentNestedExecutionId),
  ])

  // A failed child must return its own execution reference and diagnostic
  // context through the parent's persisted sub-workflow node output.
  const failingChild = await createActiveWorkflow(`E2E Nested Failure Child ${Date.now()}`, {
    nodes: [
      { id: 'trigger', type: 'subworkflow_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'formula', type: 'formula', position: { x: 300, y: 0 }, data: { expression: '(' } },
    ],
    edges: [{ id: 'trigger-formula', source: 'trigger', target: 'formula' }],
    variables: [],
  })
  const failingParent = await createActiveWorkflow(`E2E Nested Failure Parent ${Date.now()}`, callsChild(failingChild))
  const failingStart = await request(`/api/v1/workflows/${failingParent}/execute`, {
    method: 'POST',
    headers: { 'Idempotency-Key': `phase1-nested-failure-${Date.now()}` },
    body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
  })
  const failingExecutionId = failingStart?.data?.executionId
  if (!failingExecutionId) throw new Error('Nested failure parent did not return an execution id')
  let failingStatus = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${failingExecutionId}`)
    failingStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(failingStatus)) break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (failingStatus !== 'failed') throw new Error(`Parent did not fail when its child failed: ${failingStatus}`)
  const failureLogs = await request(`/api/v1/executions/${failingExecutionId}/logs?limit=200`)
  const failedChildNode = (failureLogs?.data?.data || []).find(row => row.node_type === 'sub_workflow')
  const failedChildOutput = failedChildNode?.output && typeof failedChildNode.output === 'object' ? failedChildNode.output : {}
  if (failedChildNode?.status !== 'error' || typeof failedChildOutput.childExecutionId !== 'string' ||
      !['failed', 'timeout', 'cancelled'].includes(failedChildOutput.status) ||
      typeof failedChildOutput.error?.message !== 'string') {
    throw new Error(`Parent did not persist the child execution failure and diagnostic details (node: ${failedChildNode ? `status=${failedChildNode.status}, output=${JSON.stringify(failedChildNode.output).slice(0, 500)}` : 'absent from logs'}, parent status: ${failingStatus})`)
  }

  // A failed workflow containing only a failed nested orchestration step
  // can be retried, and duplicate retry requests converge on one new run.
  const retryKey = `phase1-retry-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const retryRequest = () => request(`/api/v1/executions/${failingExecutionId}/retry`, {
    method: 'POST',
    headers: { 'Idempotency-Key': retryKey },
    body: JSON.stringify({}),
  })
  const [retryStart, duplicateRetryStart] = await Promise.all([retryRequest(), retryRequest()])
  const nestedRetryExecutionId = retryStart?.data?.executionId
  if (!nestedRetryExecutionId || duplicateRetryStart?.data?.executionId !== nestedRetryExecutionId) {
    throw new Error('Duplicate safe retry requests did not converge on the same execution')
  }
  let nestedRetryStatus = null
  for (let i = 0; i < 40; i += 1) {
    const detail = await request(`/api/v1/executions/${nestedRetryExecutionId}`)
    nestedRetryStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(nestedRetryStatus)) break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (nestedRetryStatus !== 'failed') throw new Error(`Retried nested failure scenario ended in an unexpected state: ${nestedRetryStatus}`)

  if (localAdmin) {
    // Cancelling a parent while it waits on a child must cancel the actual
    // persisted child execution, not only the parent polling loop.
    const slowChild = await createActiveWorkflow(`E2E Nested Slow Child ${Date.now()}`, {
      nodes: [
        { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
        { id: 'delay', type: 'delay', position: { x: 300, y: 0 }, data: { seconds: 30 } },
      ],
      edges: [{ id: 'trigger-delay', source: 'trigger', target: 'delay' }],
      variables: [],
    })
    const cancellingParent = await createActiveWorkflow(`E2E Nested Cancelling Parent ${Date.now()}`, callsChild(slowChild))
    const cancellingStart = await request(`/api/v1/workflows/${cancellingParent}/execute`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `phase1-nested-cancel-${Date.now()}` },
      body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
    })
    const cancellingExecutionId = cancellingStart?.data?.executionId
    if (!cancellingExecutionId) throw new Error('Nested cancellation parent did not return an execution id')
    let runningChildId = null
    for (let i = 0; i < 40 && !runningChildId; i += 1) {
      const { data: childRecord, error: childLookupError } = await localAdmin
        .from('executions')
        .select('id,status')
        .eq('project_id', project.id)
        .eq('parent_execution_id', cancellingExecutionId).eq('parent_node_id', 'child')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (childLookupError) throw new Error(`Could not inspect persisted nested child: ${childLookupError.message}`)
      if (childRecord?.id) runningChildId = String(childRecord.id)
      else await new Promise(resolve => setTimeout(resolve, 250))
    }
    if (!runningChildId) throw new Error('Nested cancellation test did not observe a persisted child execution')
    await request(`/api/v1/executions/${cancellingExecutionId}/cancel`, { method: 'POST', body: JSON.stringify({}) })
    // A repeat cancel of a now-terminal execution is rejected with the precise
    // terminal-state message — that rejection IS the safe, defined behavior;
    // the state assertions below prove nothing was corrupted.
    await request(`/api/v1/executions/${cancellingExecutionId}/cancel`, { method: 'POST', body: JSON.stringify({}), expectedStatus: 400 })
    for (let i = 0; i < 20; i += 1) {
      const [parentDetail, childDetail] = await Promise.all([
        request(`/api/v1/executions/${cancellingExecutionId}`),
        request(`/api/v1/executions/${runningChildId}`),
      ])
      if (parentDetail?.data?.status === 'cancelled' && childDetail?.data?.status === 'cancelled') break
      await new Promise(resolve => setTimeout(resolve, 250))
    }
    const [cancelledParent, cancelledChild] = await Promise.all([
      request(`/api/v1/executions/${cancellingExecutionId}`),
      request(`/api/v1/executions/${runningChildId}`),
    ])
    if (cancelledParent?.data?.status !== 'cancelled' || cancelledChild?.data?.status !== 'cancelled') {
      throw new Error(`Parent cancellation did not reach the nested child (parent=${cancelledParent?.data?.status}, child=${cancelledChild?.data?.status})`)
    }

    // Also cancel the child directly while its parent is waiting. Repeating
    // the child cancellation must remain safe, and the parent must observe
    // the child's terminal cancellation rather than wait forever or succeed.
    const directlyCancelledChildWorkflow = await createActiveWorkflow(`E2E Directly Cancelled Child ${Date.now()}`, {
      nodes: [
        { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
        { id: 'delay', type: 'delay', position: { x: 300, y: 0 }, data: { seconds: 30 } },
      ],
      edges: [{ id: 'trigger-delay', source: 'trigger', target: 'delay' }],
      variables: [],
    })
    const waitingParentWorkflow = await createActiveWorkflow(
      `E2E Parent Waiting On Directly Cancelled Child ${Date.now()}`,
      callsChild(directlyCancelledChildWorkflow),
    )
    const waitingParentStart = await request(`/api/v1/workflows/${waitingParentWorkflow}/execute`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `phase1-direct-child-cancel-${Date.now()}` },
      body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
    })
    const waitingParentExecutionId = waitingParentStart?.data?.executionId
    if (!waitingParentExecutionId) throw new Error('Direct child-cancellation parent did not return an execution id')

    let directlyCancelledChildId = null
    for (let i = 0; i < 40 && !directlyCancelledChildId; i += 1) {
      const { data: childRecord, error: childLookupError } = await localAdmin
        .from('executions')
        .select('id,status')
        .eq('project_id', project.id)
        .eq('parent_execution_id', waitingParentExecutionId).eq('parent_node_id', 'child')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (childLookupError) throw new Error(`Could not inspect directly cancellable child: ${childLookupError.message}`)
      if (childRecord?.id && ['pending', 'running'].includes(String(childRecord.status))) {
        directlyCancelledChildId = String(childRecord.id)
      } else {
        await new Promise(resolve => setTimeout(resolve, 250))
      }
    }
    if (!directlyCancelledChildId) throw new Error('Direct child-cancellation test did not observe its pending/running child')
    await request(`/api/v1/executions/${directlyCancelledChildId}/cancel`, { method: 'POST', body: JSON.stringify({}) })
    await request(`/api/v1/executions/${directlyCancelledChildId}/cancel`, { method: 'POST', body: JSON.stringify({}), expectedStatus: 400 })

    let directlyCancelledParentStatus = null
    for (let i = 0; i < 40; i += 1) {
      const [parentDetail, childDetail] = await Promise.all([
        request(`/api/v1/executions/${waitingParentExecutionId}`),
        request(`/api/v1/executions/${directlyCancelledChildId}`),
      ])
      directlyCancelledParentStatus = parentDetail?.data?.status
      if (directlyCancelledParentStatus === 'failed' && childDetail?.data?.status === 'cancelled') break
      await new Promise(resolve => setTimeout(resolve, 250))
    }
    const [directlyCancelledParent, directlyCancelledChild] = await Promise.all([
      request(`/api/v1/executions/${waitingParentExecutionId}`),
      request(`/api/v1/executions/${directlyCancelledChildId}`),
    ])
    const directCancellationLogs = await request(`/api/v1/executions/${waitingParentExecutionId}/logs?limit=200`)
    const directCancellationNode = (directCancellationLogs?.data?.data || []).find(row => row.node_type === 'sub_workflow')
    const directCancellationOutput = directCancellationNode?.output && typeof directCancellationNode.output === 'object'
      ? directCancellationNode.output
      : {}
    if (directlyCancelledParent?.data?.status !== 'failed'
      || directlyCancelledChild?.data?.status !== 'cancelled'
      || directCancellationNode?.status !== 'error'
      || directCancellationOutput.childExecutionId !== directlyCancelledChildId
      || directCancellationOutput.status !== 'cancelled') {
      throw new Error(`Direct child cancellation did not propagate to the waiting parent (parent=${directlyCancelledParent?.data?.status}, child=${directlyCancelledChild?.data?.status}, node=${directCancellationNode?.status})`)
    }
  }

  const overflowLeaf = await createActiveWorkflow(`E2E Nested Overflow Leaf ${Date.now()}`, triggerOnly())
  const overflowDepth3 = await createActiveWorkflow(`E2E Nested Overflow Depth 3 ${Date.now()}`, callsChild(overflowLeaf))
  const overflowDepth2 = await createActiveWorkflow(`E2E Nested Overflow Depth 2 ${Date.now()}`, callsChild(overflowDepth3))
  const overflowDepth1 = await createActiveWorkflow(`E2E Nested Overflow Depth 1 ${Date.now()}`, callsChild(overflowDepth2))
  const overflowRoot = await createActiveWorkflow(`E2E Nested Overflow Root ${Date.now()}`, callsChild(overflowDepth1))
  const overflowStart = await request(`/api/v1/workflows/${overflowRoot}/execute`, {
    method: 'POST',
    headers: { 'Idempotency-Key': `phase1-overflow-${Date.now()}-${Math.random().toString(36).slice(2)}` },
    body: JSON.stringify({ triggerType: 'api', triggerData: { nestedDepth: 4 } }),
  })
  const overflowExecutionId = overflowStart?.data?.executionId
  if (!overflowExecutionId) throw new Error('Overflow workflow execution did not return an id')
  let overflowStatus = null
  for (let i = 0; i < 60; i += 1) {
    const detail = await request(`/api/v1/executions/${overflowExecutionId}`)
    overflowStatus = detail?.data?.status
    if (['completed', 'failed', 'timeout', 'cancelled'].includes(overflowStatus)) break
    await new Promise(resolve => setTimeout(resolve, 1000))
  }

  // Hard-restart the actual local worker while a parent is waiting on a
  // persisted child. Recovery must reattach to that exact child; the child was
  // inside a provider call (an unsafe node: 'delay' is safe to recompute per
  // migration 0122), so the unknown in-flight attempt must fail closed
  // instead of being executed a second time.
  const workerPidFile = process.env.E2E_WORKER_PID_FILE || '/tmp/laylaflow-worker.pid'
  if (localAdmin) {
    if (!existsSync(workerPidFile)) {
      throw new Error(`Worker restart scenario cannot run: runtime runner did not provide its worker PID file (${workerPidFile})`)
    }
    const oldWorkerPid = Number(readFileSync(workerPidFile, 'utf8').trim())
    if (!Number.isSafeInteger(oldWorkerPid) || oldWorkerPid <= 0) throw new Error('Runtime worker PID file is invalid')
    // The main fake provider only starts later (inside the AI budget
    // verification), so the restart scenario runs its own provider on the same
    // port: it accepts the call and never answers, leaving the outcome unknown.
    const restartHangServer = createServer((req) => { req.resume() })
    await new Promise((resolve, reject) => {
      restartHangServer.once('error', reject)
      restartHangServer.listen(4010, '127.0.0.1', resolve)
    })
    const restartChild = await createActiveWorkflow(`E2E Restart Child ${Date.now()}`, {
      nodes: [
        { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
        { id: 'hanging-ai', type: 'openai_completion', position: { x: 300, y: 0 }, data: {
          model: 'gpt-4o-mini', prompt: 'restart-hang provider call interrupted by a worker restart', maxTokens: 32, temperature: 0,
        } },
      ],
      edges: [{ id: 'trigger-ai', source: 'trigger', target: 'hanging-ai' }],
      variables: [],
    })
    const restartParent = await createActiveWorkflow(`E2E Restart Parent ${Date.now()}`, callsChild(restartChild))
    const restartStart = await request(`/api/v1/workflows/${restartParent}/execute`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `phase1-worker-restart-${Date.now()}` },
      body: JSON.stringify({ triggerType: 'api', triggerData: {} }),
    })
    const restartParentExecutionId = restartStart?.data?.executionId
    if (!restartParentExecutionId) throw new Error('Worker restart parent did not create an execution')
    let restartChildId = null
    for (let i = 0; i < 80 && !restartChildId; i += 1) {
      const { data: childRecord, error: childLookupError } = await localAdmin.from('executions')
        .select('id,status')
        .eq('project_id', project.id)
        .eq('parent_execution_id', restartParentExecutionId).eq('parent_node_id', 'child')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (childLookupError) throw new Error(`Could not inspect worker-restart child: ${childLookupError.message}`)
      if (childRecord?.id && childRecord.status === 'running') restartChildId = String(childRecord.id)
      else await new Promise(resolve => setTimeout(resolve, 250))
    }
    if (!restartChildId) {
      const { data: childDiag } = await localAdmin.from('executions')
        .select('id,status,error,current_node_id')
        .eq('project_id', project.id)
        .eq('parent_execution_id', restartParentExecutionId)
      const { data: parentDiag } = await localAdmin.from('executions').select('id,status,error').eq('id', restartParentExecutionId)
      throw new Error(`Worker restart test did not observe its persisted running child (llmCalls=${fakeLlmCalls}) child=${JSON.stringify(childDiag)} parent=${JSON.stringify(parentDiag)}`)
    }
    try { stopProcessTree(oldWorkerPid) }
    catch (error) { throw new Error(`Could not stop the original runtime worker process tree: ${error instanceof Error ? error.message : String(error)}`) }
    const staleAt = new Date(Date.now() - 5 * 60 * 1000).toISOString()
    const { error: staleMarkerError } = await localAdmin.from('executions')
      .update({ started_at: staleAt, worker_heartbeat_at: staleAt })
      .in('id', [restartParentExecutionId, restartChildId])
      .eq('status', 'running')
    if (staleMarkerError) throw new Error(`Could not mark interrupted executions stale for recovery: ${staleMarkerError.message}`)

    const restartedWorker = spawn('bun', ['src/worker.ts'], {
      cwd: process.cwd(),
      env: process.env,
      stdio: 'ignore',
    })
    await new Promise((resolve, reject) => {
      restartedWorker.once('spawn', resolve)
      restartedWorker.once('error', reject)
    })
    if (!restartedWorker.pid) throw new Error('Restarted worker did not expose a process ID')
    writeFileSync(workerPidFile, String(restartedWorker.pid))
    // The replacement worker is intentionally detached from this E2E process.
    // The outer local runner owns its PID and is responsible for stopping it.
    restartedWorker.unref()

    let recoveredParentStatus = null
    for (let i = 0; i < 90; i += 1) {
      const [parentDetail, childDetail] = await Promise.all([
        request(`/api/v1/executions/${restartParentExecutionId}`),
        request(`/api/v1/executions/${restartChildId}`),
      ])
      recoveredParentStatus = parentDetail?.data?.status
      if (recoveredParentStatus === 'failed' && childDetail?.data?.status === 'failed') break
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
    if (recoveredParentStatus !== 'failed') {
      const { data: diag } = await localAdmin.from('executions')
        .select('id,status,error,worker_lease_id,worker_heartbeat_at,started_at,finished_at')
        .in('id', [restartParentExecutionId, restartChildId])
      throw new Error(`Restarted worker did not recover the parent/child execution tree: ${recoveredParentStatus} ${JSON.stringify(diag)}`)
    }
    const restartLogs = await request(`/api/v1/executions/${restartParentExecutionId}/logs?limit=200`)
    // Recovery reattach leaves TWO sub_workflow node rows: the interrupted
    // attempt (marked SUBWORKFLOW_PARENT_RECOVERY by reconcile_stale_execution,
    // output {}) and the reattached attempt that fails with the child's
    // diagnostics. The final attempt (logs are started_at ascending) is the
    // one carrying the reattach outcome.
    const restartNodeRows = (restartLogs?.data?.data || []).filter(row => row.node_type === 'sub_workflow')
    const recoveredChildNode = restartNodeRows[restartNodeRows.length - 1]
    const recoveredChildOutput = recoveredChildNode?.output && typeof recoveredChildNode.output === 'object' ? recoveredChildNode.output : {}
    if (recoveredChildNode?.status !== 'error'
      || recoveredChildOutput.childExecutionId !== restartChildId
      || recoveredChildOutput.status !== 'failed'
      || recoveredChildOutput.error?.code !== 'WORKER_CRASH_DURING_NODE') {
      throw new Error(`Restart recovery did not reattach to the original child and preserve its unknown in-flight outcome (attempts: ${restartNodeRows.length}, final node: ${recoveredChildNode ? `status=${recoveredChildNode.status}, output=${JSON.stringify(recoveredChildNode.output).slice(0, 400)}` : 'absent'})`)
    }
    const { count: recoveredChildCount, error: recoveredChildCountError } = await localAdmin.from('executions')
      .select('id', { count: 'exact', head: true })
      .eq('project_id', project.id)
      .eq('parent_execution_id', restartParentExecutionId).eq('parent_node_id', 'child')
    if (recoveredChildCountError || recoveredChildCount !== 1) {
      throw new Error('Worker restart created a duplicate nested child execution instead of reattaching to the persisted child')
    }
    restartHangServer.closeAllConnections()
    await new Promise(resolve => restartHangServer.close(resolve))
  }

  if (overflowStatus !== 'failed') throw new Error(`Nested workflow beyond the supported depth was not rejected: ${overflowStatus}`)
  // The SUBWORKFLOW_DEPTH rejection is written where the fourth child would
  // have been created — inside the depth-3 execution's own logs. Each outer
  // level wraps its child's failure as SUBWORKFLOW_FAILED, so the root's logs
  // can never carry the original code. Walk the persisted parent chain
  // (plaintext trigger_data containment in this local stack) down to the
  // depth-3 execution and assert the diagnostic there.
  if (!localAdmin) throw new Error('Depth-four diagnostic verification requires the local service-role database client')
  let overflowLevelId = overflowExecutionId
  for (let level = 1; level <= 3; level += 1) {
    const { data: childExec } = await localAdmin.from('executions')
      .select('id')
      .eq('project_id', project.id)
      .eq('parent_execution_id', overflowLevelId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (!childExec?.id) break
    overflowLevelId = String(childExec.id)
  }
  const overflowLogs = await request(`/api/v1/executions/${overflowLevelId}/logs?limit=200`)
  const overflowNode = (overflowLogs?.data?.data || []).find(row => row.node_type === 'sub_workflow' && row.status === 'error' && row.error?.code === 'SUBWORKFLOW_DEPTH')
  if (!overflowNode || overflowNode.error.retryable !== false) {
    throw new Error(`Depth-four rejection did not persist the non-retryable SUBWORKFLOW_DEPTH diagnostic (checked execution ${overflowLevelId} under root ${overflowExecutionId})`)
  }

  await verifyLocalAiBudgetRuntime(primary, project.id, workflowId, executionId, createActiveWorkflow)

  const budgetReconciliationTest = spawn('bun', ['run', 'scripts/test-ai-budget-reconciliation-runtime.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, E2E_TEST_ORG_ID: localOrgId, E2E_TEST_EXECUTION_ID: executionId },
    stdio: 'inherit',
  })
  await new Promise((resolve, reject) => {
    budgetReconciliationTest.once('error', reject)
    budgetReconciliationTest.once('exit', code => {
      if (code === 0) resolve()
      else reject(new Error(`Workflow AI budget reconciliation runtime test exited with ${code}`))
    })
  })


  console.log('E2E passed: workflow execution/replay, branch checkpoints, duplicate-event idempotency, nested depth-three/concurrent execution, depth-four rejection, child failure/cancellation/restart recovery, instrumented AI budgets, pricing-profile API/RPC selection and fail-closed scope, normalized invoice API import/request-level reconciliation, OpenAI Cost CSV and Costs API JSON imports, flattened and legacy bucketed Anthropic Cost JSON imports with export-total checks, third-party normalized signed charge/fee/tax/discount/credit/refund/adjustment imports, legacy AWS CUR and CUR 2.0 Bedrock CSV imports, incomplete-page/stale/provisional provider report rejection with zero persisted lines.')
} finally {
  if (fakeLlmServer) await new Promise(resolve => fakeLlmServer.close(resolve))
  if (localAdmin && credentialIds.length) {
    try { await localAdmin.from('credentials').delete().in('id', credentialIds) } catch {}
  }
  if (localAdmin && customConnectorIds.length) {
    try { await localAdmin.from('custom_connectors').delete().in('id', customConnectorIds) } catch {}
  }
  if (accessToken) {
    for (const id of [...new Set(workflowIds)].reverse()) {
      await request(`/api/v1/workflows/${id}`, { method: 'DELETE' }).catch(() => {})
    }
  }
  if (createdProjectId && accessToken) {
    await request(`/api/v1/projects/${createdProjectId}`, { method: 'DELETE' }).catch(() => {})
  }
}
