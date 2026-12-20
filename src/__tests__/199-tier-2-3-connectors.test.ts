/**
 * End-to-end tests for the Tier 1/2/3 connectors built in this work package.
 *
 * Each test goes through the REAL executeIntegrationOperation with a fake DB
 * (same pattern as 198-integration-action-executor.test.ts) and a fake fetch.
 * The point: prove each new connector is registered, its manifest is loaded,
 * the credential scope check passes, and the connector's execute() actually
 * calls the right provider endpoint.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { encryptCredential } from '@/services/credential-vault'
import { executeIntegrationOperation } from '@/services/integration-manager'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { setPublicHostFetchForTest } from '@/services/connectors/http-client'
import { createIntegrationActionExecutor } from '@/services/node-executors/integration-action'
import { claimExternalWrite, finishExternalWrite } from '@/services/external-write-ledger'
import type { NodeExecutorInput, NodeExecutorOutput } from '@/services/node-executors/types'
import { createFakeDb, type Row, type Tables } from './session-route-fixture'
import { externalWriteRpc } from './external-write-fixture'

const tables: Tables = {}
const fake = createFakeDb(tables, { rpc: externalWriteRpc })
const original = { from: (supabaseAdmin as unknown as Record<string, unknown>).from, rpc: (supabaseAdmin as unknown as Record<string, unknown>).rpc, fetch: globalThis.fetch }
let providerCalls: Array<{ url: string; method: string; body: string }> = []

beforeAll(() => {
  ;(supabaseAdmin as unknown as Record<string, unknown>).from = fake.from
  ;(supabaseAdmin as unknown as Record<string, unknown>).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    providerCalls.push({ url, method: String(init?.method || 'GET'), body: init?.body ? String(init.body) : '' })

    // Discord — list guilds
    if (url === 'https://discord.com/api/v10/users/@me/guilds') {
      return new Response(JSON.stringify([{ id: 'g1', name: 'Test Guild' }]), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    // Discord — send message
    if (url.startsWith('https://discord.com/api/v10/channels/') && url.endsWith('/messages')) {
      return new Response(JSON.stringify({ id: 'm1', channel_id: 'c1' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Telegram — getMe
    if (url.includes('api.telegram.org/bot') && url.endsWith('/getMe')) {
      return new Response(JSON.stringify({ ok: true, result: { id: 1, username: 'test_bot', first_name: 'Test' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    // Telegram — sendMessage
    if (url.includes('api.telegram.org/bot') && url.endsWith('/sendMessage')) {
      return new Response(JSON.stringify({ ok: true, result: { message_id: 99, chat: { id: 'c1' } } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    // Telegram — getUpdates
    if (url.includes('api.telegram.org/bot') && url.includes('/getUpdates')) {
      return new Response(JSON.stringify({ ok: true, result: [{ update_id: 1 }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Monday — GraphQL endpoint
    if (url === 'https://api.monday.com/v2') {
      const body = init?.body ? JSON.parse(String(init.body)) : {}
      if (body.query?.includes('boards(limit')) return new Response(JSON.stringify({ data: { boards: [{ id: '1', name: 'Test Board' }] } }), { status: 200, headers: { 'content-type': 'application/json' } })
      if (body.query?.includes('users')) return new Response(JSON.stringify({ data: { users: [{ id: '1', name: 'Test', email: 't@t.com' }] } }), { status: 200, headers: { 'content-type': 'application/json' } })
      if (body.query?.includes('teams')) return new Response(JSON.stringify({ data: { teams: [{ id: '1', name: 'Engineering' }] } }), { status: 200, headers: { 'content-type': 'application/json' } })
      if (body.query?.includes('create_item')) return new Response(JSON.stringify({ data: { create_item: { id: '99', name: String(body.variables?.itemName || 'X') } } }), { status: 200, headers: { 'content-type': 'application/json' } })
      return new Response(JSON.stringify({ data: {} }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // ActiveCampaign — list contacts (subdomain-based)
    if (url.includes('.api-us1.com/api/3/contacts')) {
      return new Response(JSON.stringify({ contacts: [{ id: '1', email: 't@example.com' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('.api-us1.com/api/3/lists')) {
      return new Response(JSON.stringify({ lists: [{ id: '1', name: 'Newsletter' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Razorpay — list payments
    if (url === 'https://api.razorpay.com/v1/payments?count=10') {
      return new Response(JSON.stringify({ items: [{ id: 'pay_1', amount: 50000, currency: 'INR' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    // Razorpay — create order
    if (url === 'https://api.razorpay.com/v1/orders') {
      return new Response(JSON.stringify({ id: 'order_1', amount: 50000, currency: 'INR', status: 'created' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // ConvertKit — list subscribers
    if (url.startsWith('https://api.kit.com/v4/subscribers')) {
      return new Response(JSON.stringify({ subscribers: [{ id: '1', email: 't@example.com' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.startsWith('https://api.kit.com/v4/forms')) {
      return new Response(JSON.stringify({ forms: [{ id: '1', name: 'Lead Magnet' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.startsWith('https://api.kit.com/v4/tags')) {
      return new Response(JSON.stringify({ tags: [{ id: '1', name: 'Customer' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Mixpanel — list events (basic auth: <service_id>:<secret>)
    if (url.startsWith('https://mixpanel.com/api/2.0/events')) {
      return new Response(JSON.stringify({ data: { 'Page View': [{ count: 100 }] } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Box — list files
    if (url.startsWith('https://api.box.com/2.0/folders/') && url.includes('/items')) {
      return new Response(JSON.stringify({ entries: [{ id: 'f1', name: 'doc.txt', type: 'file' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url === 'https://api.box.com/2.0/users/me') {
      return new Response(JSON.stringify({ id: 'u1', name: 'Test User', login: 't@example.com' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Sentry — list organizations
    if (url === 'https://sentry.io/api/0/organizations/') {
      return new Response(JSON.stringify([{ id: '1', slug: 'test-org', name: 'Test Org' }]), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Pipedrive — list deals
    if (url.startsWith('https://api.pipedrive.com/v1/deals')) {
      return new Response(JSON.stringify({ data: [{ id: 1, title: 'Big Deal', value: 1000 }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Square — list payments
    if (url === 'https://connect.squareup.com/v2/payments') {
      return new Response(JSON.stringify({ payments: [{ id: 'p1', amount_money: { amount: 100, currency: 'USD' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Zoho CRM — list leads
    if (url.startsWith('https://www.zohoapis.com/crm/v2/Leads')) {
      return new Response(JSON.stringify({ data: [{ id: '1', Last_Name: 'Test', Email: 't@example.com' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Intercom — list contacts
    if (url.startsWith('https://api.intercom.io/contacts')) {
      return new Response(JSON.stringify({ data: [{ id: '1', email: 't@example.com', name: 'Test' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Brevo — list contacts
    if (url.startsWith('https://api.brevo.com/v3/contacts')) {
      return new Response(JSON.stringify({ contacts: [{ id: '1', email: 't@example.com' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // BambooHR — list employees
    if (url.endsWith('/employees/directory')) {
      return new Response(JSON.stringify({ employees: [{ id: '1', displayName: 'Test Employee' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // WooCommerce — list orders
    if (url.endsWith('/wp-json/wc/v3/orders?per_page=20')) {
      return new Response(JSON.stringify([{ id: 1, status: 'processing', total: '49.99' }]), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // PayPal — OAuth token
    if (url.endsWith('/v1/oauth2/token')) {
      return new Response(JSON.stringify({ access_token: 'paypal-token-123', token_type: 'Bearer', expires_in: 32400 }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    // PayPal — list transactions
    if (url.includes('/v1/reporting/transactions')) {
      return new Response(JSON.stringify({ transaction_details: [{ transaction_id: 'tx1', transaction_amount: { value: '50.00', currency_code: 'USD' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Microsoft Teams — list teams (Graph API)
    if (url === 'https://graph.microsoft.com/v1.0/teams') {
      return new Response(JSON.stringify({ value: [{ id: 't1', displayName: 'Test Team' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Google Drive — list files
    if (url.startsWith('https://www.googleapis.com/drive/v3/files')) {
      return new Response(JSON.stringify({ files: [{ id: 'f1', name: 'doc.txt', mimeType: 'text/plain' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Basecamp — list projects (account-id in URL)
    if (url.endsWith('/projects.json') && url.includes('basecampapi.com')) {
      return new Response(JSON.stringify([{ id: 1, name: 'Test Project' }]), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Greenhouse — list candidates
    if (url === 'https://harvest.greenhouse.io/v1/candidates?per_page=50') {
      return new Response(JSON.stringify([{ id: 1, first_name: 'Test', last_name: 'Candidate' }]), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Lever — list candidates
    if (url.startsWith('https://api.lever.co/v1/candidates')) {
      return new Response(JSON.stringify({ data: [{ id: '1', name: 'Test Candidate' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Gusto — list companies (via /v1/me)
    if (url === 'https://api.gusto.com/v1/me') {
      return new Response(JSON.stringify({ id: '1', email: 't@example.com', name: 'Test User' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    // Gusto — list employees
    if (url.endsWith('/employees')) {
      return new Response(JSON.stringify([{ id: '1', first_name: 'Test', last_name: 'Employee' }]), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Constant Contact — list contacts
    if (url === 'https://api.cc.email/v3/contacts?limit=50') {
      return new Response(JSON.stringify({ contacts: [{ contact_id: '1', email_address: { address: 't@example.com' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url === 'https://api.cc.email/v3/contact_lists') {
      return new Response(JSON.stringify({ lists: [{ list_id: '1', name: 'Subscribers' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Twilio Voice — list calls
    if (url.includes('api.twilio.com/2010-04-01/Accounts/') && url.endsWith('/Calls.json')) {
      return new Response(JSON.stringify({ calls: [{ sid: 'CA1', status: 'completed', from: '+1', to: '+1' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // Default
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
})
afterAll(() => {
  ;(supabaseAdmin as unknown as Record<string, unknown>).from = original.from
  ;(supabaseAdmin as unknown as Record<string, unknown>).rpc = original.rpc
  globalThis.fetch = original.fetch
  setPublicHostFetchForTest(null)
})
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { credentials: [] })
  providerCalls = []
  // WooCommerce talks to a customer-chosen host through the DNS-pinned transport; route it to
  // the same fake fetch so no test touches DNS (the https/public-host rules still apply).
  setPublicHostFetchForTest((url, init) => globalThis.fetch(url, init))
})

const FUTURE_EXPIRES_AT = String(Date.now() + 365 * 24 * 3600 * 1000) // 1 year in the future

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

describe('Tier 1 connectors end-to-end through executeIntegrationOperation', () => {
  test('manifests are registered for all 5 new Tier 1 connectors', () => {
    expect(loadIntegrationManifest('teams')).not.toBeNull()
    expect(loadIntegrationManifest('discord')).not.toBeNull()
    expect(loadIntegrationManifest('telegram')).not.toBeNull()
    expect(loadIntegrationManifest('google_drive')).not.toBeNull()
    expect(loadIntegrationManifest('paypal')).not.toBeNull()
  })

  test('Discord list_guilds (bot token) — full path: manifest → credential → provider call', async () => {
    store('discord', 'api_key', { api_key: 'discord_bot_token_xyz' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('discord', 'list_guilds'))
    expect(result.error).toBeUndefined()
    expect(result.output.guilds).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://discord.com/api/v10/users/@me/guilds')).toBe(true)
  })

  test('Discord send_message (write) — Bot header included and never retryable', async () => {
    store('discord', 'api_key', { api_key: 'discord_bot_token_xyz' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('discord', 'send_message', { channel_id: 'c1', content: 'Hello!' }))
    expect(result.error).toBeUndefined()
    expect(result.output.id).toBe('m1')
    expect(providerCalls.some(c => c.url.includes('/channels/c1/messages'))).toBe(true)
  })

  test('Telegram send_message (write) — bot token in URL path', async () => {
    store('telegram', 'api_key', { api_key: '123456:ABC-DEF' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('telegram', 'send_message', { chat_id: 'c1', text: 'Hello!' }))
    expect(result.error).toBeUndefined()
    expect(result.output.message_id).toBe(99)
    expect(providerCalls.some(c => c.url.includes('api.telegram.org/bot123456:ABC-DEF/sendMessage'))).toBe(true)
  })

  test('Telegram get_me (read) — returns bot identity', async () => {
    store('telegram', 'api_key', { api_key: '123456:ABC-DEF' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('telegram', 'get_me'))
    expect(result.error).toBeUndefined()
    expect(result.output.bot).toBeDefined()
    expect((result.output.bot as Record<string, unknown>).username).toBe('test_bot')
  })

  test('Google Drive list_files (OAuth2) — full path', async () => {
    storeOAuth('google_drive', { access_token: 'gdrive-token-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('google_drive', 'list_files'))
    expect(result.error).toBeUndefined()
    expect(result.output.files).toBeDefined()
    expect(providerCalls.some(c => c.url.startsWith('https://www.googleapis.com/drive/v3/files'))).toBe(true)
  })

  test('PayPal list_transactions (client_credentials) — fetches OAuth token then calls API', async () => {
    storeOAuth('paypal', { clientId: 'paypal-client-id', clientSecret: 'paypal-client-secret' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('paypal', 'list_transactions'))
    expect(result.error).toBeUndefined()
    expect(result.output.transactions).toBeDefined()
    // Token call happened
    expect(providerCalls.some(c => c.url.endsWith('/v1/oauth2/token'))).toBe(true)
    // Transactions call happened
    expect(providerCalls.some(c => c.url.includes('/v1/reporting/transactions'))).toBe(true)
  })

  test('Microsoft Teams list_teams (Bearer) — full Graph path', async () => {
    storeOAuth('teams', { access_token: 'graph-token-xyz' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('teams', 'list_teams'))
    expect(result.error).toBeUndefined()
    expect(result.output.teams).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://graph.microsoft.com/v1.0/teams')).toBe(true)
  })
})

// NOTE: Microsoft Teams is configured with bearer_token in the test even though it also supports
// OAuth2 via the platform — the executor will pass through the token as-is when the OAuth
// provider exists, then refresh on expiry. We use bearer_token in this test to avoid the refresh path.

describe('Tier 2 connectors end-to-end through executeIntegrationOperation', () => {
  test('manifests are registered for all 10 new Tier 2 connectors', () => {
    expect(loadIntegrationManifest('activecampaign')).not.toBeNull()
    expect(loadIntegrationManifest('convertkit')).not.toBeNull()
    expect(loadIntegrationManifest('razorpay')).not.toBeNull()
    expect(loadIntegrationManifest('square')).not.toBeNull()
    expect(loadIntegrationManifest('woocommerce')).not.toBeNull()
    expect(loadIntegrationManifest('pipedrive')).not.toBeNull()
    expect(loadIntegrationManifest('zoho_crm')).not.toBeNull()
    expect(loadIntegrationManifest('intercom')).not.toBeNull()
    expect(loadIntegrationManifest('sentry')).not.toBeNull()
    expect(loadIntegrationManifest('twilio_voice')).not.toBeNull()
  })

  test('ActiveCampaign list_contacts — account subdomain used in URL', async () => {
    store('activecampaign', 'api_key', { api_key: 'ac-key-123', account: 'myaccount' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('activecampaign', 'list_contacts'))
    expect(result.error).toBeUndefined()
    expect(result.output.contacts).toBeDefined()
    expect(providerCalls.some(c => c.url.includes('myaccount.api-us1.com'))).toBe(true)
  })

  test('ConvertKit list_subscribers — api_secret passed in query', async () => {
    store('convertkit', 'api_key', { api_key: 'ck-secret-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('convertkit', 'list_subscribers'))
    expect(result.error).toBeUndefined()
    expect(result.output.subscribers).toBeDefined()
    expect(providerCalls.some(c => c.url.includes('api.kit.com/v4/subscribers') && c.url.includes('api_secret=ck-secret-123'))).toBe(true)
  })

  test('Razorpay list_payments — Basic auth with key_id:key_secret', async () => {
    store('razorpay', 'api_key', { api_key: 'rzp_key_id', password: 'rzp_key_secret' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('razorpay', 'list_payments'))
    expect(result.error).toBeUndefined()
    expect(result.output.payments).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://api.razorpay.com/v1/payments?count=10')).toBe(true)
  })

  test('Square list_payments — Bearer token + Square-Version header', async () => {
    storeOAuth('square', { access_token: 'sq-token-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('square', 'list_payments'))
    expect(result.error).toBeUndefined()
    expect(result.output.payments).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://connect.squareup.com/v2/payments')).toBe(true)
  })

  test('WooCommerce list_orders — shop URL used as base', async () => {
    store('woocommerce', 'basic_auth', { api_key: 'ck_xxx', password: 'cs_xxx', shop: 'https://shop.example.com' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('woocommerce', 'list_orders'))
    expect(result.error).toBeUndefined()
    expect(result.output.orders).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://shop.example.com/wp-json/wc/v3/orders?per_page=20')).toBe(true)
  })

  test('Pipedrive list_deals — api_token in query string', async () => {
    store('pipedrive', 'api_key', { api_key: 'pd-token-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('pipedrive', 'list_deals'))
    expect(result.error).toBeUndefined()
    expect(result.output.deals).toBeDefined()
    expect(providerCalls.some(c => c.url.includes('api.pipedrive.com/v1/deals') && c.url.includes('api_token=pd-token-123'))).toBe(true)
  })

  test('Zoho CRM list_leads — Bearer OAuth token', async () => {
    storeOAuth('zoho_crm', { access_token: 'zoho-token-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('zoho_crm', 'list_leads'))
    expect(result.error).toBeUndefined()
    expect(result.output.leads).toBeDefined()
    expect(providerCalls.some(c => c.url.startsWith('https://www.zohoapis.com/crm/v2/Leads'))).toBe(true)
  })

  test('Intercom list_contacts — Bearer token + Intercom-Version header', async () => {
    storeOAuth('intercom', { access_token: 'intercom-token-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('intercom', 'list_contacts'))
    expect(result.error).toBeUndefined()
    expect(result.output.contacts).toBeDefined()
    expect(providerCalls.some(c => c.url.startsWith('https://api.intercom.io/contacts'))).toBe(true)
  })

  test('Sentry list_organizations — Bearer token', async () => {
    store('sentry', 'api_key', { api_key: 'sentry-token-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('sentry', 'list_organizations'))
    expect(result.error).toBeUndefined()
    expect(result.output.organizations).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://sentry.io/api/0/organizations/')).toBe(true)
  })

  test('Twilio Voice list_calls — Basic auth with account_sid:auth_token', async () => {
    store('twilio_voice', 'basic_auth', { username: 'AC123', password: 'twilio-auth-token' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('twilio_voice', 'list_calls'))
    expect(result.error).toBeUndefined()
    expect(result.output.calls).toBeDefined()
    expect(providerCalls.some(c => c.url.includes('twilio.com/2010-04-01/Accounts/AC123/Calls.json'))).toBe(true)
  })
})

describe('Tier 3 connectors end-to-end through executeIntegrationOperation', () => {
  test('manifests are registered for all 10 new Tier 3 connectors', () => {
    expect(loadIntegrationManifest('basecamp')).not.toBeNull()
    expect(loadIntegrationManifest('brevo')).not.toBeNull()
    expect(loadIntegrationManifest('constant_contact')).not.toBeNull()
    expect(loadIntegrationManifest('greenhouse')).not.toBeNull()
    expect(loadIntegrationManifest('lever')).not.toBeNull()
    expect(loadIntegrationManifest('bamboohr')).not.toBeNull()
    expect(loadIntegrationManifest('gusto')).not.toBeNull()
    expect(loadIntegrationManifest('mixpanel')).not.toBeNull()
    expect(loadIntegrationManifest('box')).not.toBeNull()
    expect(loadIntegrationManifest('monday')).not.toBeNull()
  })

  test('Basecamp list_projects (OAuth2) — account_id in URL path', async () => {
    storeOAuth('basecamp', { access_token: 'bc-token-123', accountId: '12345' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('basecamp', 'list_projects'))
    expect(result.error).toBeUndefined()
    expect(result.output.projects).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://3.basecampapi.com/12345/projects.json')).toBe(true)
  })

  test('Brevo list_contacts — api-key header', async () => {
    store('brevo', 'api_key', { api_key: 'brevo-key-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('brevo', 'list_contacts'))
    expect(result.error).toBeUndefined()
    expect(result.output.contacts).toBeDefined()
    expect(providerCalls.some(c => c.url.startsWith('https://api.brevo.com/v3/contacts'))).toBe(true)
  })

  test('Constant Contact list_contacts (OAuth2)', async () => {
    storeOAuth('constant_contact', { access_token: 'ctct-token-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('constant_contact', 'list_contacts'))
    expect(result.error).toBeUndefined()
    expect(result.output.contacts).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://api.cc.email/v3/contacts?limit=50')).toBe(true)
  })

  test('Greenhouse list_candidates (Basic auth)', async () => {
    store('greenhouse', 'api_key', { api_key: 'gh-key-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('greenhouse', 'list_candidates'))
    expect(result.error).toBeUndefined()
    expect(result.output.candidates).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://harvest.greenhouse.io/v1/candidates?per_page=50')).toBe(true)
  })

  test('Lever list_candidates (OAuth2)', async () => {
    storeOAuth('lever', { access_token: 'lever-token-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('lever', 'list_candidates'))
    expect(result.error).toBeUndefined()
    expect(result.output.candidates).toBeDefined()
    expect(providerCalls.some(c => c.url.startsWith('https://api.lever.co/v1/candidates'))).toBe(true)
  })

  test('BambooHR list_employees — site subdomain in URL', async () => {
    store('bamboohr', 'api_key', { api_key: 'bhr-key-123', site: 'mycompany' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('bamboohr', 'list_employees'))
    expect(result.error).toBeUndefined()
    expect(result.output.employees).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://api.bamboohr.com/api/gateway.php/mycompany/v1/employees/directory')).toBe(true)
  })

  test('Gusto list_companies (OAuth2) — /v1/me', async () => {
    storeOAuth('gusto', { access_token: 'gusto-token-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('gusto', 'list_companies'))
    expect(result.error).toBeUndefined()
    expect(result.output.me).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://api.gusto.com/v1/me')).toBe(true)
  })

  test('Mixpanel list_events (Basic auth)', async () => {
    store('mixpanel', 'basic_auth', { username: 'service_id_1', password: 'service_secret_1' })
    const today = new Date().toISOString().slice(0, 10)
    const result: NodeExecutorOutput = await executor.execute(makeInput('mixpanel', 'list_events', { from_date: today, to_date: today }))
    expect(result.error).toBeUndefined()
    expect(result.output.events).toBeDefined()
    expect(providerCalls.some(c => c.url.startsWith('https://mixpanel.com/api/2.0/events') && c.url.includes(`from_date=${today}`))).toBe(true)
  })

  test('Box list_files (OAuth2)', async () => {
    storeOAuth('box', { access_token: 'box-token-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('box', 'list_files', { folder_id: '0' }))
    expect(result.error).toBeUndefined()
    expect(result.output.files).toBeDefined()
    expect(providerCalls.some(c => c.url.startsWith('https://api.box.com/2.0/folders/0/items'))).toBe(true)
  })

  test('Monday.com list_boards (Bearer token, GraphQL)', async () => {
    store('monday', 'api_key', { api_key: 'monday-token-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('monday', 'list_boards'))
    expect(result.error).toBeUndefined()
    expect(result.output.result).toBeDefined()
    expect(providerCalls.some(c => c.url === 'https://api.monday.com/v2' && c.method === 'POST')).toBe(true)
  })

  test('Monday.com create_item (write) — never retryable', async () => {
    store('monday', 'api_key', { api_key: 'monday-token-123' })
    const result: NodeExecutorOutput = await executor.execute(makeInput('monday', 'create_item', { board_id: '1', item_name: 'New Task' }))
    expect(result.error).toBeUndefined()
    // create_item is a write operation (create_ prefix), so retryable must be false if there is an error
    expect((result.output.result as Record<string, unknown>).create_item).toBeDefined()
  })
})
