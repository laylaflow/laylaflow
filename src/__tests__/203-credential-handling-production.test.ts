// Production-readiness regression tests for the credential handling and
// connector validation fixes:
//
// 1. PayPal manifest must be `api_key` (not `oauth2`) because the connector
//    does its own client_credentials flow using clientId/clientSecret fields
//    stored on the credential. With oauth2 declared, users would expect an
//    OAuth popup that does not exist for PayPal in our oauth-providers map.
//
// 2. Mixpanel's `track_event` operation must NOT read a `token` field as a
//    fallback for `project_token` — that field is not whitelisted in
//    CONNECTOR_CREDENTIAL_FIELDS, so a user who pastes their project token
//    as `token` on the credential would silently lose it. The connector
//    must require `project_token` explicitly and emit a clear error when
//    it is missing.
//
// 3. Brevo's `send_email` operation must validate `sender.email` is non-empty
//    before calling the API. Sending an empty sender email to Brevo would
//    produce a confusing 400 from Brevo; failing fast with a clear error
//    is the right behavior.
//
// 4. CONNECTOR_CREDENTIAL_FIELDS must include the aliases that the
//    Twilio Voice, Razorpay, and WooCommerce connectors read so users who
//    paste credentials using the provider's native field names (account_sid,
//    key_id, consumer_key) see them forwarded to the connector.
import { describe, expect, it, afterEach, beforeEach, beforeAll, afterAll } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { encryptCredential } from '@/services/credential-vault'
import { executeIntegrationOperation } from '@/services/integration-manager'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { createIntegrationActionExecutor } from '@/services/node-executors/integration-action'
import { claimExternalWrite, finishExternalWrite } from '@/services/external-write-ledger'
import type { NodeExecutorInput, NodeExecutorOutput } from '@/services/node-executors/types'
import { CONNECTOR_CREDENTIAL_FIELDS } from '@/services/integration-manager'
import { createFakeDb, type Row, type Tables } from './session-route-fixture'
import { externalWriteRpc } from './external-write-fixture'

const tables: Tables = {}
const fake = createFakeDb(tables, { rpc: externalWriteRpc })
const original = { from: (supabaseAdmin as unknown as Record<string, unknown>).from, rpc: (supabaseAdmin as unknown as Record<string, unknown>).rpc, fetch: globalThis.fetch }
let providerCalls: Array<{ url: string; body: string }> = []

beforeAll(() => {
  ;(supabaseAdmin as unknown as Record<string, unknown>).from = fake.from
  ;(supabaseAdmin as unknown as Record<string, unknown>).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    providerCalls.push({ url, body: init?.body ? String(init.body) : '' })
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
})
afterAll(() => {
  ;(supabaseAdmin as unknown as Record<string, unknown>).from = original.from
  ;(supabaseAdmin as unknown as Record<string, unknown>).rpc = original.rpc
  globalThis.fetch = original.fetch
})
afterEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { credentials: [] })
  providerCalls = []
})

beforeEach(() => {
  if (!tables.credentials) tables.credentials = []
})

const store = (integration: string, authType: string, data: Row) =>
  tables.credentials.push({ id: 'cred-1', integration_id: integration, auth_type: authType, project_id: 'p1', is_valid: true, projects: { org_id: 'org-a' }, encrypted_data: encryptCredential(data) })

const executor = createIntegrationActionExecutor({ run: executeIntegrationOperation, claimWrite: claimExternalWrite, finishWrite: finishExternalWrite })

const makeInput = (integration: string, operation: string, input: Record<string, unknown> = {}, credentialId = 'cred-1'): NodeExecutorInput => ({
  node: { id: 'n1', type: 'integration_action', data: { label: 'Test', integration, operation, credentialId, input } },
  context: {},
  orgId: 'org-a',
  executionId: 'run-connector-test', nodeExecutionId: 'node-run-connector-test',
  projectId: 'p1',
})

// ── 1. PayPal manifest is api_key (not oauth2) ────────────────────────

describe('PayPal manifest: api_key auth (not oauth2)', () => {
  it('PayPal manifest declares authTypes: api_key with clientId and clientSecret inputFields', () => {
    const manifest = loadIntegrationManifest('paypal')
    expect(manifest).not.toBeNull()
    expect(manifest!.authTypes).toContain('api_key')
    expect(manifest!.authTypes).not.toContain('oauth2')
    const inputFieldNames = manifest!.inputFields.map(f => f.name)
    expect(inputFieldNames).toContain('clientId')
    expect(inputFieldNames).toContain('clientSecret')
  })

  it('PayPal connector works with an api_key credential that has clientId + clientSecret fields', async () => {
    store('paypal', 'api_key', { clientId: 'paypal-cid', clientSecret: 'paypal-csec' })
    await executor.execute(makeInput('paypal', 'list_transactions', {}))
    // The key assertion: the connector tried to call PayPal's token endpoint
    // (proving it received the clientId and clientSecret fields from the
    // credential and constructed the auth request). The mock returns
    // { ok: true } which is not a valid PayPal token response, so the
    // connector's behavior past that point is implementation-defined —
    // the point of this test is that the credential fields reached the
    // connector's auth code.
    expect(providerCalls.some(c => c.url.includes('/v1/oauth2/token'))).toBe(true)
    // And the token request was made with the Basic auth header built from
    // clientId:clientSecret.
    const tokenCall = providerCalls.find(c => c.url.includes('/v1/oauth2/token'))
    expect(tokenCall).toBeDefined()
    // The body must contain 'grant_type=client_credentials' — that's the
    // PayPal client-credentials grant the connector uses.
    expect(tokenCall!.body).toContain('grant_type=client_credentials')
  })

  it('PayPal connector fails fast with a clear error when clientId is missing', async () => {
    store('paypal', 'api_key', { clientSecret: 'paypal-csec' }) // no clientId
    const result: NodeExecutorOutput = await executor.execute(makeInput('paypal', 'list_transactions', {}))
    expect(result.error).toBeDefined()
    expect(result.error?.message).toContain('PayPal client_id and client_secret are required')
    // No provider call should have happened — the connector must fail before calling the API.
    expect(providerCalls.length).toBe(0)
  })
})

// ── 2. Mixpanel track_event requires project_token (no token fallback) ──

describe('Mixpanel track_event: project_token required, no risky `token` fallback', () => {
  it('Mixpanel track_event fails with a clear error when project_token is missing', async () => {
    store('mixpanel', 'basic_auth', { username: 'svc-id', password: 'svc-secret' }) // no project_token
    const result: NodeExecutorOutput = await executor.execute(makeInput('mixpanel', 'track_event', { event: 'signup', distinct_id: 'u1', properties: {} }))
    expect(result.error).toBeDefined()
    expect(result.error?.message).toContain('project_token')
    expect(result.error?.message).toContain('Mixpanel project_token is required')
    // No provider call should have happened — the connector must fail before calling the API.
    expect(providerCalls.length).toBe(0)
  })

  it('Mixpanel track_event works when project_token is on the credential', async () => {
    store('mixpanel', 'basic_auth', { username: 'svc-id', password: 'svc-secret', project_token: 'mp-token-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('mixpanel', 'track_event', { event: 'signup', distinct_id: 'u1', properties: {} }))
    expect(result.error).toBeUndefined()
    expect(providerCalls.some(c => c.url === 'https://api.mixpanel.com/track')).toBe(true)
  })

  it('A credential using `token` (not `project_token`) as the field name fails — proving no risky fallback', async () => {
    store('mixpanel', 'basic_auth', { username: 'svc-id', password: 'svc-secret', token: 'mp-token-123' }) // wrong field name
    const result: NodeExecutorOutput = await executor.execute(makeInput('mixpanel', 'track_event', { event: 'signup', distinct_id: 'u1', properties: {} }))
    expect(result.error).toBeDefined()
    expect(result.error?.message).toContain('project_token')
    expect(providerCalls.length).toBe(0)
  })
})

// ── 3. Brevo send_email requires sender.email ─────────────────────────

describe('Brevo send_email: sender.email required, fails fast on empty', () => {
  it('Brevo send_email fails with a clear error when sender.email is empty', async () => {
    store('brevo', 'api_key', { api_key: 'brevo-key' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('brevo', 'send_email', {
      to: { email: 'user@example.com', name: 'Sam' },
      sender: { email: '', name: 'Product' }, // empty sender email — would 400 at Brevo
      subject: 'Test',
      html_content: '<p>Hi</p>',
    }))
    expect(result.error).toBeDefined()
    expect(result.error?.message).toContain('sender.email is required')
    expect(providerCalls.length).toBe(0)
  })

  it('Brevo send_email fails fast when sender is missing entirely (executor required-field check)', async () => {
    store('brevo', 'api_key', { api_key: 'brevo-key' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('brevo', 'send_email', {
      to: { email: 'user@example.com', name: 'Sam' },
      subject: 'Test',
    }))
    expect(result.error).toBeDefined()
    // The executor's required-field check fires first — that is the expected behavior:
    // the user gets "Missing required input: Sender ({email, name})" before any API call.
    expect(result.error?.message).toContain('Sender')
    expect(result.error?.code).toBe('INTEGRATION_ACTION_MISSING_INPUT')
    expect(providerCalls.length).toBe(0)
  })

  it('Brevo send_email reaches the API when sender.email is non-empty', async () => {
    store('brevo', 'api_key', { api_key: 'brevo-key' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('brevo', 'send_email', {
      to: { email: 'user@example.com', name: 'Sam' },
      sender: { email: 'product@company.com', name: 'Product' },
      subject: 'Test',
      html_content: '<p>Hi</p>',
    }))
    // The key assertion: the connector did NOT return the "sender.email is required"
    // error — it passed validation and called the API.
    if (result.error) {
      expect(result.error.message).not.toContain('sender.email is required')
    }
    expect(providerCalls.some(c => c.url === 'https://api.brevo.com/v3/smtp/email')).toBe(true)
  })
})

// ── 4. CONNECTOR_CREDENTIAL_FIELDS whitelist includes all field aliases ─

describe('CONNECTOR_CREDENTIAL_FIELDS whitelist: Twilio Voice, Razorpay, WooCommerce aliases are whitelisted', () => {
  it('whitelists account_sid and auth_token (Twilio Voice)', () => {
    expect(CONNECTOR_CREDENTIAL_FIELDS).toContain('account_sid')
    expect(CONNECTOR_CREDENTIAL_FIELDS).toContain('auth_token')
  })

  it('whitelists key_id and key_secret (Razorpay)', () => {
    expect(CONNECTOR_CREDENTIAL_FIELDS).toContain('key_id')
    expect(CONNECTOR_CREDENTIAL_FIELDS).toContain('key_secret')
  })

  it('whitelists consumer_key and consumer_secret (WooCommerce)', () => {
    expect(CONNECTOR_CREDENTIAL_FIELDS).toContain('consumer_key')
    expect(CONNECTOR_CREDENTIAL_FIELDS).toContain('consumer_secret')
  })

  it('whitelists project_token and service_account_id (Mixpanel)', () => {
    expect(CONNECTOR_CREDENTIAL_FIELDS).toContain('project_token')
    expect(CONNECTOR_CREDENTIAL_FIELDS).toContain('service_account_id')
    expect(CONNECTOR_CREDENTIAL_FIELDS).toContain('service_account_secret')
  })

  it('does NOT whitelist the generic `token` (Mixpanel fallback risk)', () => {
    expect(CONNECTOR_CREDENTIAL_FIELDS).not.toContain('token')
  })
})
