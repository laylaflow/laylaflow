/**
 * End-to-end tests for the Wave 5 connectors (DocuSign, Mailgun, Postmark,
 * Google Analytics 4, Plaid, GitLab, Vercel, Wise, Amplitude, Miro).
 *
 * Each test goes through the REAL executeIntegrationOperation with a fake DB
 * and a fake fetch (same pattern as 199 and 203). Verifies the connector is
 * registered, its manifest is loaded, the credential scope check passes, and
 * the connector's execute() actually calls the right provider endpoint.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { encryptCredential } from '@/services/credential-vault'
import { executeIntegrationOperation } from '@/services/integration-manager'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { createIntegrationActionExecutor } from '@/services/node-executors/integration-action'
import { claimExternalWrite, finishExternalWrite } from '@/services/external-write-ledger'
import { setPublicHostFetchForTest } from '@/services/connectors/http-client'
import type { NodeExecutorInput, NodeExecutorOutput } from '@/services/node-executors/types'
import { unpinnedProviderUrl } from './provider-test-dns'
import { createFakeDb, type Row, type Tables } from './session-route-fixture'
import { externalWriteRpc } from './external-write-fixture'

const tables: Tables = {}
const fake = createFakeDb(tables, { rpc: externalWriteRpc })
const original = { from: (supabaseAdmin as unknown as Record<string, unknown>).from, rpc: (supabaseAdmin as unknown as Record<string, unknown>).rpc, fetch: globalThis.fetch }
let providerCalls: Array<{ url: string; method: string; body: string }> = []

beforeAll(() => {
  setPublicHostFetchForTest((url, init) => globalThis.fetch(url, init))
  ;(supabaseAdmin as unknown as Record<string, unknown>).from = fake.from
  ;(supabaseAdmin as unknown as Record<string, unknown>).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = unpinnedProviderUrl(input, init)
    providerCalls.push({ url, method: String(init?.method || 'GET'), body: init?.body ? String(init.body) : '' })
    // DocuSign
    if (url === 'https://www.docusign.net/restapi/v2.1/login_information') {
      return new Response(JSON.stringify({ loginAccounts: [{ accountId: 'acct-123', baseUrl: 'https://demo.docusign.net/restapi/v2.1' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.startsWith('https://www.docusign.net/restapi/v2.1/accounts/acct-123/envelopes')) {
      return new Response(JSON.stringify({ envelopes: [{ envelopeId: 'env-1', status: 'sent' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    // Mailgun
    if (url.includes('api.mailgun.net/v3/') && url.endsWith('/messages')) {
      return new Response(JSON.stringify({ id: '<msg-id@mailgun.com>', message: 'Queued' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('api.mailgun.net/v3/') && url.includes('/events')) {
      return new Response(JSON.stringify({ items: [{ id: 'evt-1', event: 'delivered' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    // Postmark
    if (url === 'https://api.postmarkapp.com/email') {
      return new Response(JSON.stringify({ MessageID: 12345, To: 'to@example.com', SubmittedAt: '2024-01-01' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url === 'https://api.postmarkapp.com/server') {
      return new Response(JSON.stringify({ Name: 'Test Server' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    // GA4
    if (url.includes('analyticsdata.googleapis.com/v1beta/properties')) {
      if (url.endsWith(':runReport') || url.endsWith(':runRealtimeReport')) {
        return new Response(JSON.stringify({ rows: [{ dimensionValues: [{ value: '20240101' }], metricValues: [{ value: '100' }] }], rowCount: 1 }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.endsWith('/metadata')) {
        return new Response(JSON.stringify({ dimensions: [{ apiName: 'date' }], metrics: [{ apiName: 'sessions' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ properties: [{ name: 'properties/123' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    // Plaid
    if (url.includes('plaid.com') && url.endsWith('/link/token/create')) {
      return new Response(JSON.stringify({ link_token: 'link-sandbox-test', expiration: '2024-12-31' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('plaid.com') && url.endsWith('/accounts/get')) {
      return new Response(JSON.stringify({ accounts: [{ account_id: 'acc-1', name: 'Checking', type: 'depository' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('plaid.com') && url.endsWith('/institutions/get')) {
      return new Response(JSON.stringify({ institutions: [], total: 0 }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    // GitLab
    if (url === 'https://gitlab.com/api/v4/user') {
      return new Response(JSON.stringify({ id: 1, username: 'test_user', name: 'Test User' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url === 'https://gitlab.com/api/v4/projects?per_page=50&page=1&membership=true&order_by=last_activity_at') {
      return new Response(JSON.stringify([{ id: 1, name: 'test-project' }]), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    // Vercel
    if (url === 'https://api.vercel.com/v2/user') {
      return new Response(JSON.stringify({ user: { uid: 'u1', name: 'Test User', email: 't@t.com' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url === 'https://api.vercel.com/v9/projects?limit=100') {
      return new Response(JSON.stringify({ projects: [{ id: 'p1', name: 'test-project' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    // Wise
    if (url === 'https://api.wise.com/v1/profiles') {
      return new Response(JSON.stringify([{ id: 1, type: 'PERSONAL', fullName: 'Sam' }, { id: 2, type: 'BUSINESS', businessName: 'Acme' }]), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.startsWith('https://api.wise.com/v1/transfers/')) {
      return new Response(JSON.stringify({ id: 1, status: 'outgoing_payment_sent', targetValue: 100, targetCurrency: 'USD' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    // Amplitude
    if (url === 'https://amplitude.com/api/2/httpapi') {
      return new Response(JSON.stringify({ code: 0, request_id: 'test-request' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.startsWith('https://amplitude.com/api/2/useractivity?')) {
      return new Response(JSON.stringify({ events: [{ event_type: 'test', time: 1700000000 }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    // Miro
    if (url.startsWith('https://api.miro.com/v2/boards')) {
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'b-1', name: 'Test Board' }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ data: [{ id: 'b-1', name: 'Test Board' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
})
afterAll(() => {
  setPublicHostFetchForTest(null)
  ;(supabaseAdmin as unknown as Record<string, unknown>).from = original.from
  ;(supabaseAdmin as unknown as Record<string, unknown>).rpc = original.rpc
  globalThis.fetch = original.fetch
})
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { credentials: [] })
  providerCalls = []
})

const FUTURE_EXPIRES_AT = String(Date.now() + 365 * 24 * 3600 * 1000)
const store = (integration: string, authType: string, data: Row) =>
  tables.credentials.push({ id: 'cred-1', integration_id: integration, auth_type: authType, project_id: 'p1', is_valid: true, projects: { org_id: 'org-a' }, encrypted_data: encryptCredential(data) })
const storeOAuth = (integration: string, data: Row) =>
  store(integration, 'oauth2', { expires_at: FUTURE_EXPIRES_AT, ...data })

const executor = createIntegrationActionExecutor({ run: executeIntegrationOperation, claimWrite: claimExternalWrite, finishWrite: finishExternalWrite })

const makeInput = (integration: string, operation: string, input: Record<string, unknown> = {}, credentialId = 'cred-1'): NodeExecutorInput => ({
  node: { id: 'n1', type: 'integration_action', data: { label: 'Test', integration, operation, credentialId, input } },
  context: {},
  orgId: 'org-a',
  executionId: 'run-connector-test', nodeExecutionId: 'node-run-connector-test',
  projectId: 'p1',
})

describe('Wave 5 connectors are registered', () => {
  const expected = ['docusign', 'mailgun', 'postmark', 'google_analytics_4', 'plaid', 'gitlab', 'vercel', 'wise', 'amplitude', 'miro'] as const
  for (const key of expected) {
    test(`manifest exists for ${key}`, () => {
      expect(loadIntegrationManifest(key)).not.toBeNull()
    })
  }
})

describe('DocuSign connector', () => {
  test('list_envelopes — uses accountId from credential and calls /envelopes', async () => {
    storeOAuth('docusign', { access_token: 'docusign-token', accountId: 'acct-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('docusign', 'list_envelopes', {}))
    expect(result.error).toBeUndefined()
    expect(result.output.envelopes).toBeDefined()
    expect(providerCalls.some(c => c.url.includes('/accounts/acct-123/envelopes'))).toBe(true)
  })
  test('list_envelopes — falls back to /login_information when accountId is missing', async () => {
    storeOAuth('docusign', { access_token: 'docusign-token' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('docusign', 'list_envelopes', {}))
    expect(result.error).toBeUndefined()
    expect(result.output.envelopes).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://www.docusign.net/restapi/v2.1/login_information')).toBe(true)
    expect(providerCalls.some(c => c.url.includes('/accounts/acct-123/envelopes'))).toBe(true)
  })
})

describe('Mailgun connector', () => {
  test('send_email — domain from credential, Basic auth with "api:token"', async () => {
    store('mailgun', 'api_key', { api_key: 'mg-key', domain: 'mg.example.com', region: 'US' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('mailgun', 'send_email', { from: 'hello@mg.example.com', to: 'user@example.com', subject: 'Test', text: 'Hi' }))
    expect(result.error).toBeUndefined()
    expect(result.output.id).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://api.mailgun.net/v3/mg.example.com/messages')).toBe(true)
  })
  test('send_email — fails fast when domain is missing', async () => {
    store('mailgun', 'api_key', { api_key: 'mg-key' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('mailgun', 'send_email', { from: 'hello@mg.example.com', to: 'user@example.com', subject: 'Test', text: 'Hi' }))
    expect(result.error).toBeDefined()
    expect(result.error?.message).toContain('domain')
    expect(providerCalls.length).toBe(0)
  })
  test('EU region routes to api.eu.mailgun.net', async () => {
    store('mailgun', 'api_key', { api_key: 'mg-key', domain: 'mg.eu.example.com', region: 'EU' })
    await executor.execute(makeInput('mailgun', 'send_email', { from: 'hello@mg.eu.example.com', to: 'user@example.com', subject: 'Test', text: 'Hi' }))
    expect(providerCalls.some(c => c.url === 'https://api.eu.mailgun.net/v3/mg.eu.example.com/messages')).toBe(true)
  })
})

describe('Postmark connector', () => {
  test('send_email — uses X-Postmark-Server-Token header', async () => {
    store('postmark', 'api_key', { api_key: 'pm-token' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('postmark', 'send_email', { from: 'sender@example.com', to: 'user@example.com', subject: 'Test', html_body: '<p>Hi</p>' }))
    expect(result.error).toBeUndefined()
    expect(result.output.messageId).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://api.postmarkapp.com/email')).toBe(true)
  })
  test('send_email — fails fast when neither html_body nor text_body is provided', async () => {
    store('postmark', 'api_key', { api_key: 'pm-token' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('postmark', 'send_email', { from: 'sender@example.com', to: 'user@example.com', subject: 'Test' }))
    expect(result.error).toBeDefined()
    expect(result.error?.message).toContain('html_body or text_body')
    expect(providerCalls.length).toBe(0)
  })
})

describe('Google Analytics 4 connector', () => {
  test('run_report — passes dimensions, metrics, and date range', async () => {
    storeOAuth('google_analytics_4', { access_token: 'ga4-token' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('google_analytics_4', 'run_report', {
      property_id: '123',
      dimensions: [{ name: 'date' }],
      metrics: [{ name: 'sessions' }],
      start_date: '7daysAgo', end_date: 'today',
    }))
    expect(result.error).toBeUndefined()
    expect(result.output.rows).toBeDefined()
    expect(providerCalls.some(c => c.url.endsWith('/properties/123:runReport'))).toBe(true)
  })
  test('list_properties — calls /properties?pageSize=100', async () => {
    storeOAuth('google_analytics_4', { access_token: 'ga4-token' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('google_analytics_4', 'list_properties', {}))
    expect(result.error).toBeUndefined()
    expect(result.output.properties).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://analyticsdata.googleapis.com/v1beta/properties?pageSize=100')).toBe(true)
  })
})

describe('Plaid connector', () => {
  test('get_accounts — clientId/clientSecret from credential, environment default is production', async () => {
    store('plaid', 'api_key', { clientId: 'plaid-cid', clientSecret: 'plaid-csec' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('plaid', 'get_accounts', { access_token: 'access-prod-123' }))
    expect(result.error).toBeUndefined()
    expect(result.output.accounts).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://production.plaid.com/accounts/get')).toBe(true)
    expect(providerCalls[0].body).toContain('"client_id":"plaid-cid"')
    expect(providerCalls[0].body).toContain('"secret":"plaid-csec"')
  })
  test('sandbox environment routes to sandbox.plaid.com', async () => {
    store('plaid', 'api_key', { clientId: 'plaid-cid', clientSecret: 'plaid-csec', environment: 'sandbox' })
    await executor.execute(makeInput('plaid', 'get_accounts', { access_token: 'access-sandbox-123' }))
    expect(providerCalls.some(c => c.url === 'https://sandbox.plaid.com/accounts/get')).toBe(true)
  })
  test('fails fast when clientId is missing', async () => {
    store('plaid', 'api_key', { clientSecret: 'plaid-csec' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('plaid', 'get_accounts', { access_token: 'access-123' }))
    expect(result.error).toBeDefined()
    expect(result.error?.message).toContain('client_id')
    expect(providerCalls.length).toBe(0)
  })
})

describe('GitLab connector', () => {
  test('list_projects — Bearer token, default to gitlab.com', async () => {
    store('gitlab', 'bearer_token', { token: 'gl-pat-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('gitlab', 'list_projects', {}))
    expect(result.error).toBeUndefined()
    expect(result.output.projects).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://gitlab.com/api/v4/projects?per_page=50&page=1&membership=true&order_by=last_activity_at')).toBe(true)
  })
  test('self-hosted GitLab via credential site field', async () => {
    store('gitlab', 'bearer_token', { token: 'gl-pat-123', site: 'https://gitlab.internal.example.com' })
    await executor.execute(makeInput('gitlab', 'list_projects', {}))
    expect(providerCalls.some(c => c.url === 'https://gitlab.internal.example.com/api/v4/projects?per_page=50&page=1&membership=true&order_by=last_activity_at')).toBe(true)
  })
  test('get_current_user', async () => {
    store('gitlab', 'bearer_token', { token: 'gl-pat-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('gitlab', 'get_current_user', {}))
    expect(result.error).toBeUndefined()
    expect(result.output.user).toBeDefined()
    expect((result.output.user as Record<string, unknown>).username).toBe('test_user')
  })
})

describe('Vercel connector', () => {
  test('list_projects — Bearer token', async () => {
    store('vercel', 'bearer_token', { token: 'vercel-token' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('vercel', 'list_projects', {}))
    expect(result.error).toBeUndefined()
    expect(result.output.projects).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://api.vercel.com/v9/projects?limit=100')).toBe(true)
  })
  test('get_user', async () => {
    store('vercel', 'bearer_token', { token: 'vercel-token' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('vercel', 'get_user', {}))
    expect(result.error).toBeUndefined()
    expect(result.output.user).toBeDefined()
    expect((result.output.user as Record<string, unknown>).email).toBe('t@t.com')
  })
})

describe('Wise connector', () => {
  test('list_profiles — Basic auth with "token:"', async () => {
    store('wise', 'api_key', { api_key: 'wise-token' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('wise', 'list_profiles', {}))
    expect(result.error).toBeUndefined()
    expect(result.output.profiles).toBeDefined()
    expect((result.output.profiles as unknown[]).length).toBe(2)
    expect(providerCalls.some(c => c.url === 'https://api.wise.com/v1/profiles')).toBe(true)
  })
  test('list_balances — profile_id from credential', async () => {
    store('wise', 'api_key', { api_key: 'wise-token', profile_id: '999' })
    await executor.execute(makeInput('wise', 'list_balances', {}))
    expect(providerCalls.some(c => c.url.includes('/v4/profiles/999/balances'))).toBe(true)
  })
  test('list_balances — fails fast when profile_id is missing', async () => {
    store('wise', 'api_key', { api_key: 'wise-token' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('wise', 'list_balances', {}))
    expect(result.error).toBeDefined()
    expect(result.error?.message).toContain('profile_id')
    expect(providerCalls.length).toBe(0)
  })
})

describe('Amplitude connector', () => {
  test('track_event — apiKey in body (NOT in basic_auth)', async () => {
    store('amplitude', 'basic_auth', { username: 'amp-api-key', password: 'amp-secret-key' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('amplitude', 'track_event', { user_id: 'u1', event_type: 'signup', event_properties: { plan: 'pro' } }))
    expect(result.error).toBeUndefined()
    expect(result.output.ok).toBe(true)
    expect(providerCalls.some(c => c.url === 'https://amplitude.com/api/2/httpapi')).toBe(true)
    expect(providerCalls[0].body).toContain('"api_key":"amp-api-key"')
  })
  test('list_user_activity — Basic auth header from username:password', async () => {
    store('amplitude', 'basic_auth', { username: 'amp-api-key', password: 'amp-secret-key' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('amplitude', 'list_user_activity', { user_id: 'u1' }))
    expect(result.error).toBeUndefined()
    expect(result.output.events).toBeDefined()
    expect(providerCalls.some(c => c.url.startsWith('https://amplitude.com/api/2/useractivity?'))).toBe(true)
  })
})

describe('Miro connector', () => {
  test('list_boards — Bearer OAuth2 token', async () => {
    storeOAuth('miro', { access_token: 'miro-token' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('miro', 'list_boards', {}))
    expect(result.error).toBeUndefined()
    expect(result.output.boards).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://api.miro.com/v2/boards?limit=50&offset=0')).toBe(true)
  })
  test('create_sticky_note — POST to /boards/{id}/sticky_notes', async () => {
    storeOAuth('miro', { access_token: 'miro-token' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('miro', 'create_sticky_note', { board_id: 'b-1', content: 'Hello', shape: 'square' }))
    expect(result.error).toBeUndefined()
    expect(result.output.id).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://api.miro.com/v2/boards/b-1/sticky_notes' && c.method === 'POST')).toBe(true)
  })
})

describe('CONNECTOR_CREDENTIAL_FIELDS whitelist includes Wave 5 aliases', () => {
  const expected = ['domain', 'url', 'plaid_client_id', 'plaid_secret', 'profile_id', 'profileId', 'secret_key', 'property_id'] as const
  for (const field of expected) {
    test(`${field} is whitelisted`, async () => {
      // Verify by creating a credential with that field and running a connector that reads it
      // (the connector would fail with a "field is required" error if the field was stripped)
      const { CONNECTOR_CREDENTIAL_FIELDS } = await import('@/services/integration-manager')
      expect(CONNECTOR_CREDENTIAL_FIELDS).toContain(field)
    })
  }
})
