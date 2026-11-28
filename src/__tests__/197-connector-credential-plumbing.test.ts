// The connectors written for the template library read bring-your-own-app OAuth values and tenant
// identifiers (clientId, clientSecret, refreshToken, realmId, tenantId, shop, site ...) from ctx.auth.
// Their own tests hand them a fake ctx, so nothing proved the REAL path delivers those fields. These
// tests run the real executeIntegrationOperation with an encrypted stored credential.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { decryptCredentialAsync, encryptCredential } from '@/services/credential-vault'
import { executeIntegrationOperation, pickConnectorCredentialFields } from '@/services/integration-manager'
import { getOAuthProvider } from '@/services/connectors/oauth-providers'
import { createFakeDb, type Row, type Tables } from './session-route-fixture'

const tables: Tables = {}
const fake = createFakeDb(tables, { rpc: () => undefined })
const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc, fetch: globalThis.fetch }
let calls: Array<{ url: string; body: string; headers: Record<string, string> }> = []

beforeAll(() => {
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const headers: Record<string, string> = {}
    new Headers(init?.headers).forEach((value, key) => { headers[key.toLowerCase()] = value })
    calls.push({ url, body: init?.body ? String(init.body) : '', headers })
    if (url.includes('identity.xero.com')) return new Response(JSON.stringify({ access_token: 'xero-access', refresh_token: 'rt-ROTATED', expires_in: 1800 }), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url.includes('/oauth2/token')) return new Response(JSON.stringify({ access_token: 'fresh-dropbox-token', expires_in: 14400 }), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url.includes('api.personio.de/v1/auth')) return new Response(JSON.stringify({ data: { token: 'personio-access' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    return new Response(JSON.stringify({ entries: [], has_more: false }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
})
afterAll(() => {
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
  globalThis.fetch = original.fetch
})
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { credentials: [] })
  calls = []
})
const store = (integration: string, authType: string, data: Row) =>
  tables.credentials.push({ id: 'cred-1', integration_id: integration, auth_type: authType, project_id: 'p1', is_valid: true, projects: { org_id: 'org-a' }, encrypted_data: encryptCredential(data) })
const run = (integration: string, operation: string, input: Row = {}) =>
  executeIntegrationOperation('cred-1', operation, input, undefined, { projectId: 'p1', integrationId: integration, orgId: 'org-a' })

describe('bring-your-own-app OAuth credentials reach their connector', () => {
  test('Dropbox with client id, secret and refresh token (no expiry stored) is NOT blocked, and the connector receives them', async () => {
    store('dropbox', 'oauth2', { client_id: 'cid', client_secret: 'csecret', refresh_token: 'rt-1' })
    const result = await run('dropbox', 'list_folder', { path: '' })
    expect(result.error).toBeUndefined()
    const tokenCall = calls.find(c => c.url.includes('/oauth2/token'))
    expect(tokenCall).toBeDefined()
    expect(tokenCall!.body).toContain('refresh_token=rt-1')
    expect(tokenCall!.body).toContain('client_id=cid')
    expect(calls.some(c => c.url.includes('list_folder'))).toBe(true)
  })

  test('an oauth2 credential with NO app values and no platform provider still refuses with a reconnect message', async () => {
    store('dropbox', 'oauth2', { access_token: 'stale' })
    const result = await run('dropbox', 'list_folder', { path: '' })
    expect(result.code).toBe('OAUTH_REFRESH_UNSUPPORTED')
    expect(calls).toHaveLength(0)
  })
})

describe('Twilio combined API-key authentication', () => {
  test('list_messages accepts the same Account SID:Auth Token credential as send_sms', async () => {
    store('twilio', 'api_key', { apiKey: 'AC-test-account:twilio-auth-token' })
    const result = await run('twilio', 'list_messages', {})
    expect(result.error).toBeUndefined()
    expect(calls.some(call => call.url.includes('/2010-04-01/Accounts/AC-test-account/Messages.json'))).toBe(true)
  })
})

describe('Crisp token-pair authentication', () => {
  test('uses Basic auth and the website tier for a website token keypair', async () => {
    store('crisp', 'api_key', { apiKey: 'crisp-identifier:crisp-secret', tier: 'website' })
    const result = await run('crisp', 'list_conversations', { payload: { website_id: 'website-1' } })
    expect(result.error).toBeUndefined()
    const call = calls.find(c => c.url.includes('/website/website-1/conversations'))
    expect(call?.headers.authorization).toBe(`Basic ${btoa('crisp-identifier:crisp-secret')}`)
    expect(call?.headers['x-crisp-tier']).toBe('website')
  })

  test('conversation read and message send use the documented singular conversation routes', async () => {
    store('crisp', 'api_key', { apiKey: 'crisp-identifier:crisp-secret' })
    const read = await run('crisp', 'get_conversation', { payload: { website_id: 'website-1', session_id: 'session-1' } })
    expect(read.error).toBeUndefined()
    expect(calls.some(c => c.url.endsWith('/website/website-1/conversation/session-1'))).toBe(true)

    const send = await run('crisp', 'send_message', { payload: {
      website_id: 'website-1', session_id: 'session-1',
      type: 'text', from: 'operator', origin: 'chat', content: 'hello',
    } })
    expect(send.error).toBeUndefined()
    expect(calls.some(c => c.url.endsWith('/website/website-1/conversation/session-1/message'))).toBe(true)
  })
})

describe('Datadog application-key authentication', () => {
  test('sends both required Datadog API headers', async () => {
    store('datadog', 'api_key', { apiKey: 'dd-api-key', appKey: 'dd-app-key' })
    const result = await run('datadog', 'list_monitors', { payload: {} })
    expect(result.error).toBeUndefined()
    const call = calls.find(c => c.url === 'https://api.datadoghq.com/api/v1/monitor')
    expect(call?.headers['dd-api-key']).toBe('dd-api-key')
    expect(call?.headers['dd-application-key']).toBe('dd-app-key')
  })
})

describe('Plaid client-credential authentication', () => {
  test('Plaid connects with its client ID and secret without a dummy API key', async () => {
    store('plaid', 'api_key', { clientId: 'plaid-client-id', clientSecret: 'plaid-client-secret', environment: 'sandbox' })
    const result = await run('plaid', 'create_link_token', {
      user: { client_user_id: 'laylaflow-test-user' },
      products: ['transactions'],
      country_codes: ['US'],
    })
    expect(result.error).toBeUndefined()
    expect(calls.some(call => call.url === 'https://sandbox.plaid.com/link/token/create')).toBe(true)
  })
})

describe('Razorpay two-part API key authentication', () => {
  test('the API key and required key secret reach the Razorpay connector', async () => {
    store('razorpay', 'api_key', { apiKey: 'rzp_test_key', key_secret: 'rzp_test_secret' })
    const result = await run('razorpay', 'list_payments', {})
    expect(result.error).toBeUndefined()
    expect(calls.some(call => call.url.includes('api.razorpay.com/v1/payments'))).toBe(true)
  })
})

describe('Personio client-credentials authentication', () => {
  test('Personio executes with its required client ID and secret without a dummy API key', async () => {
    store('personio', 'api_key', { clientId: 'personio-client-id', clientSecret: 'personio-client-secret' })
    const result = await run('personio', 'list_employees', {})
    expect(result.error).toBeUndefined()
    expect(calls.some(call => call.url === 'https://api.personio.de/v1/auth')).toBe(true)
    expect(calls.some(call => call.url.includes('/v1/company/employees'))).toBe(true)
  })
})

describe('whitelisted credential fields', () => {
  test('only the named fields are copied, as strings', () => {
    const picked = pickConnectorCredentialFields({ realm_id: 12345, tenantId: 't', shop: 'x.myshopify.com', password: 'p', evil: 'nope', clientSecret: '', nested: { a: 1 } })
    expect(picked).toEqual({ realm_id: '12345', tenantId: 't', shop: 'x.myshopify.com' })
  })
})

describe('Google Forms has a platform OAuth provider', () => {
  test('connect and refresh use the Google endpoints with read-only form scopes', () => {
    const provider = getOAuthProvider('google_forms')
    expect(provider?.config.tokenUrl).toBe('https://oauth2.googleapis.com/token')
    expect(provider?.config.scopes.every(scope => scope.includes('readonly'))).toBe(true)
  })
})

describe('rotating refresh tokens are saved', () => {
  test('Xero issues a new refresh token on every refresh; the stored credential is updated so the next call works', async () => {
    store('xero', 'oauth2', { client_id: 'cid', client_secret: 'csecret', refresh_token: 'rt-OLD', tenant_id: 'tenant-1' })
    await run('xero', 'list_invoices', {})
    const saved = await decryptCredentialAsync(String(tables.credentials[0].encrypted_data))
    expect(saved.refresh_token).toBe('rt-ROTATED')
    expect(saved.client_secret).toBe('csecret')
    expect(saved.tenant_id).toBe('tenant-1')
  })
})
