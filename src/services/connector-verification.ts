import { executeOperation, type ConnectorContext } from '@/services/connectors/registry'
import { getCircuitBreaker } from '@/services/circuit-breaker'

/**
 * Contract verification for connectors.
 *
 * This proves how a connector behaves when the provider misbehaves, by running its real operation through the
 * real execution path (`executeOperation`: timeouts, circuit breaker, error normalisation) against a simulated
 * provider. It does NOT prove the live provider accepts our requests. Only a run against the real service with a
 * real account can do that, and only that may be recorded in connector-live-verification.ts. The report keeps the
 * two apart: contract results never set `liveVerified`.
 */

/** A value standing in for a real credential; it must never come back out in a result. */
export const SECRET_SENTINEL = 'verify-secret-sentinel-7f3a91c2'

export type ContractCheckId =
  | 'reaches_provider'
  | 'credential_host_allowlist'
  | 'auth_rejected'
  | 'rate_limited'
  | 'server_error'
  | 'network_failure'
  | 'hang'
  | 'no_secret_leak'

export interface ContractCheckResult { id: ContractCheckId; passed: boolean; detail: string }
export interface ContractReport { integration: string; operation: string; checks: ContractCheckResult[]; passed: boolean }

export interface ContractProbe {
  integration: string
  /** A read-only operation: the probe must never be able to change anything even if pointed at a real account. */
  operation: string
  input: Record<string, unknown>
  auth: ConnectorContext['auth']
  /** Hosts the operation may talk to. A request anywhere else, with a credential attached, fails the probe. */
  hosts: string[]
  /** For providers that reject bad credentials with an HTTP 200 and an error body (Slack). Default: HTTP 401. */
  authFailure?: { status: number; body: unknown }
  /** Providers that exchange a refresh token before every call (QuickBooks): that host always answers with a token, so the scenario under test reaches the real API call. */
  tokenExchange?: { host: string }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

type Recorded = { url: string; host: string }
type Behaviour = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

async function runScenario(probe: ContractProbe, behaviour: Behaviour, abortAfterMs?: number) {
  const realFetch = globalThis.fetch
  const requests: Recorded[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    let host = ''
    try { host = new URL(url).hostname } catch { /* a malformed URL is reported through the host check */ }
    requests.push({ url, host })
    if (probe.tokenExchange && host === probe.tokenExchange.host) return json({ access_token: SECRET_SENTINEL, expires_in: 3600 })
    return behaviour(input, init)
  }) as typeof fetch
  getCircuitBreaker(`${probe.integration}.${probe.operation}`).reset()
  const controller = new AbortController()
  const timer = abortAfterMs === undefined ? null : setTimeout(() => controller.abort(), abortAfterMs)
  const started = Date.now()
  try {
    const response = await executeOperation(probe.integration, probe.operation, { auth: { ...probe.auth }, env: {}, signal: controller.signal }, { ...probe.input })
    return { response, thrown: null as string | null, requests, elapsedMs: Date.now() - started }
  } catch (error) {
    return { response: null, thrown: error instanceof Error ? error.message : String(error), requests, elapsedMs: Date.now() - started }
  } finally {
    if (timer) clearTimeout(timer)
    globalThis.fetch = realFetch
    getCircuitBreaker(`${probe.integration}.${probe.operation}`).reset()
  }
}

/** Runs every contract check for one probe. Never throws. */
export async function runContractChecks(probe: ContractProbe): Promise<ContractReport> {
  const checks: ContractCheckResult[] = []
  const add = (id: ContractCheckId, passed: boolean, detail: string) => checks.push({ id, passed, detail })
  const everything: unknown[] = []

  const ok = await runScenario(probe, async () => json({}))
  everything.push(ok.response)
  const apiRequests = ok.requests.filter(r => r.host !== probe.tokenExchange?.host)
  add('reaches_provider', ok.thrown === null && apiRequests.length > 0,
    ok.thrown ? `The operation threw: ${ok.thrown}` : apiRequests.length === 0 ? 'The operation never made a provider request (its input is probably rejected before sending)' : `${apiRequests.length} provider request(s) made`)
  const strayHosts = [...new Set(ok.requests.map(r => r.host).filter(h => !probe.hosts.includes(h) && h !== probe.tokenExchange?.host))]
  add('credential_host_allowlist', apiRequests.length > 0 && strayHosts.length === 0,
    strayHosts.length ? `Credentials were sent to unexpected host(s): ${strayHosts.join(', ')}` : apiRequests.length === 0 ? 'No request to check' : `Only ${probe.hosts.join(', ')}`)

  const auth = probe.authFailure ?? { status: 401, body: { error: 'unauthorized' } }
  const rejected = await runScenario(probe, async () => json(auth.body, auth.status))
  everything.push(rejected.response)
  const authText = String(rejected.response?.error ?? '')
  add('auth_rejected',
    Boolean(authText) && rejected.response?.retryable !== true && (rejected.response?.code === 'PROVIDER_AUTH' || /auth|token|credential|permission|unauthori[sz]ed|forbidden|denied|reconnect/i.test(authText)),
    !authText ? 'A rejected credential did not produce an error' : rejected.response?.retryable === true ? 'A rejected credential was marked retryable (a retry cannot fix it)' : `Error: ${authText.slice(0, 120)}`)

  const limited = await runScenario(probe, async () => json({}, 429, { 'retry-after': '7' }))
  everything.push(limited.response)
  add('rate_limited',
    Boolean(limited.response?.error) && limited.response?.retryable === true && (limited.response?.retryAfterMs ?? 0) >= 7000,
    !limited.response?.error ? 'A 429 did not produce an error' : limited.response?.retryable !== true ? 'A 429 was not marked retryable' : (limited.response?.retryAfterMs ?? 0) < 7000 ? `Retry-After: 7 was not honoured (retryAfterMs=${limited.response?.retryAfterMs ?? 'missing'})` : 'Retry-After honoured')

  const unavailable = await runScenario(probe, async () => json({ error: 'unavailable' }, 503))
  everything.push(unavailable.response)
  add('server_error', Boolean(unavailable.response?.error) && unavailable.response?.retryable === true,
    !unavailable.response?.error ? 'A 503 did not produce an error' : unavailable.response?.retryable !== true ? 'A 503 was not marked retryable' : 'Reported as retryable')

  const dropped = await runScenario(probe, async () => { throw new TypeError(`fetch failed (connection reset)`) })
  everything.push(dropped.response)
  add('network_failure', dropped.thrown === null && Boolean(dropped.response?.error),
    dropped.thrown ? `A network failure escaped as an exception: ${dropped.thrown}` : dropped.response?.error ? 'Returned as an error result' : 'A network failure produced no error')

  const hung = await runScenario(probe, (_input, init) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })), { once: true })
  }), 50)
  everything.push(hung.response)
  add('hang', hung.thrown === null && Boolean(hung.response?.error) && (hung.elapsedMs < 3000),
    hung.elapsedMs >= 3000 ? `Did not stop when aborted (${hung.elapsedMs} ms)` : hung.thrown ? `Threw on abort: ${hung.thrown}` : hung.response?.error ? 'Stopped promptly on abort' : 'Abort produced no error')

  const serialised = JSON.stringify(everything)
  add('no_secret_leak', !serialised.includes(SECRET_SENTINEL),
    serialised.includes(SECRET_SENTINEL) ? 'A credential value appeared in a result' : 'No credential value in any result')

  return { integration: probe.integration, operation: probe.operation, checks, passed: checks.every(c => c.passed) }
}

const bearer = { type: 'oauth2' as const, accessToken: SECRET_SENTINEL }
const apiKey = { type: 'api_key' as const, apiKey: SECRET_SENTINEL }

/** One read operation for each priority connector, with only the inputs that operation needs. */
export const PRIORITY_PROBES: ContractProbe[] = [
  { integration: 'gmail', operation: 'list_labels', input: {}, auth: bearer, hosts: ['gmail.googleapis.com'] },
  { integration: 'google_sheets', operation: 'read_rows', input: { spreadsheet_id: 'sheet1234567890', range: 'Sheet1!A1:B2' }, auth: bearer, hosts: ['sheets.googleapis.com'] },
  { integration: 'google_drive', operation: 'list_files', input: {}, auth: bearer, hosts: ['www.googleapis.com'] },
  { integration: 'slack', operation: 'list_channels', input: {}, auth: { type: 'oauth2', botToken: SECRET_SENTINEL }, hosts: ['slack.com'], authFailure: { status: 200, body: { ok: false, error: 'invalid_auth' } } },
  { integration: 'github', operation: 'list_prs', input: { owner: 'octocat', repo: 'hello-world' }, auth: bearer, hosts: ['api.github.com'] },
  { integration: 'stripe', operation: 'list_customers', input: {}, auth: apiKey, hosts: ['api.stripe.com'] },
  { integration: 'paystack', operation: 'list_transactions', input: {}, auth: apiKey, hosts: ['api.paystack.co'] },
  { integration: 'flutterwave', operation: 'list_transactions', input: {}, auth: apiKey, hosts: ['api.flutterwave.com'] },
  { integration: 'twilio', operation: 'list_messages', input: {}, auth: { type: 'basic_auth', username: 'ACtest', password: SECRET_SENTINEL }, hosts: ['api.twilio.com'] },
  { integration: 'whatsapp', operation: 'get_phone_numbers', input: { waba_id: '123456789' }, auth: bearer, hosts: ['graph.facebook.com'] },
  { integration: 'hubspot', operation: 'list_deals', input: {}, auth: bearer, hosts: ['api.hubapi.com'] },
  { integration: 'quickbooks', operation: 'list_invoices', input: {}, auth: { type: 'oauth2', clientId: 'qb-client', clientSecret: SECRET_SENTINEL, refreshToken: SECRET_SENTINEL, realmId: '9130' }, hosts: ['quickbooks.api.intuit.com'], tokenExchange: { host: 'oauth.platform.intuit.com' } },
]

export async function runPriorityContractChecks(probes: ContractProbe[] = PRIORITY_PROBES): Promise<ContractReport[]> {
  const reports: ContractReport[] = []
  for (const probe of probes) reports.push(await runContractChecks(probe))
  return reports
}
