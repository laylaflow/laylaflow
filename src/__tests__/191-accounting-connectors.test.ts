/**
 * QuickBooks Online and Xero accounting connectors — real-world OAuth2
 * refresh-token coverage for the accounting templates (#47, #54, #57,
 * #112, etc.) in the 150-template library.
 *
 * Confirms for each connector:
 *   - Registered in the runtime connector registry.
 *   - Listed in the connector-sdk manifest with the right auth type
 *     (oauth2) and accounting category.
 *   - Listed in the automation-hub-page legacy catalog with 'Accounting'.
 *   - The 'accounting' category is in the IntegrationCategory union and
 *     the credentials/integrations pages cover it.
 *   - Each operation exchanges the refresh token for an access token on
 *     every call before hitting the provider (OAuth2 refresh-token flow).
 *   - Each operation sends the right HTTP method, headers (Authorization:
 *     Bearer, plus Xero-tenant-id for Xero, plus realm id in the URL for
 *     QuickBooks), and body shape.
 *   - Missing OAuth credentials produce the right error without hitting
 *     the network.
 *   - OAuth failures surface with the upstream error message.
 *   - Write operations (create_invoice, create_payment) send POSTs with
 *     the right body shape and require explicit inputs.
 *   - testConnection returns true on a valid OAuth exchange and false on
 *     an OAuth failure.
 *
 * No real API call is made: globalThis.fetch is stubbed per-test.
 */
import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import quickbooksConnector from '@/services/connectors/quickbooks'
import xeroConnector from '@/services/connectors/xero'
import { listConnectors, listOperations } from '@/services/connectors/registry'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'

const originalFetch = globalThis.fetch

type Call = { url: string; method: string; headers: Record<string, string>; body: string | undefined }

function stubFetch(handler: (call: Call) => { status?: number; json: unknown }) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {}
    if (init?.headers) {
      const h = init.headers as Record<string, string>
      for (const [k, v] of Object.entries(h)) headers[k] = String(v)
    }
    const call: Call = {
      url: String(input),
      method: String(init?.method ?? 'GET'),
      headers,
      body: init?.body ? String(init.body) : undefined,
    }
    const result = handler(call)
    return new Response(JSON.stringify(result.json), { status: result.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
}

afterEach(() => { globalThis.fetch = originalFetch })

function oauthCtx(extra: Record<string, unknown>): ConnectorContext {
  return { auth: { type: 'oauth2', ...extra } } as ConnectorContext
}

const QB_AUTH = { clientId: 'QB_CLIENT_ID', clientSecret: 'QB_CLIENT_SECRET', refreshToken: 'QB_REFRESH', realmId: '1231457' }
const XERO_AUTH = { clientId: 'XERO_CLIENT_ID', clientSecret: 'XERO_CLIENT_SECRET', refreshToken: 'XERO_REFRESH', tenantId: 'TENANT-XYZ' }

// ─── QuickBooks ──────────────────────────────────────────────────────────

describe('quickbooks connector registration', () => {
  it('is registered under the key quickbooks', () => {
    const c = listConnectors().find(c => c.key === 'quickbooks')
    expect(c).toBeDefined()
    expect(c?.name).toBe('QuickBooks')
  })

  it('exposes the 6 operations the templates need', () => {
    expect(listOperations('quickbooks').sort()).toEqual(['create_invoice', 'create_payment', 'get_customer', 'get_invoice', 'list_customers', 'list_invoices'].sort())
  })

  it('connector-sdk manifest lists quickbooks with oauth2 auth and the accounting category', () => {
    const m = loadIntegrationManifest('quickbooks')
    expect(m).toBeDefined()
    expect(m?.category).toBe('accounting')
    expect(m?.authTypes).toEqual(['oauth2'])
    expect(m?.operations.length).toBe(6)
    // The 4 required OAuth input fields are present.
    expect(m?.inputFields.find(f => f.name === 'clientId')?.required).toBe(true)
    expect(m?.inputFields.find(f => f.name === 'clientSecret')?.required).toBe(true)
    expect(m?.inputFields.find(f => f.name === 'refreshToken')?.required).toBe(true)
    expect(m?.inputFields.find(f => f.name === 'realmId')?.required).toBe(true)
  })

  it('automation hub legacy catalog includes quickbooks under Accounting', async () => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')).toMatch(/key:'quickbooks',\s*name:'QuickBooks',\s*category:'Accounting'/)
  })

  it('the accounting category is in the IntegrationCategory union and the credentials/integrations pages cover it', async () => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('src/lib/types.ts', 'utf8')).toMatch(/\|\s*'accounting'/)
    expect(readFileSync('src/components/integrations/credentials-page.tsx', 'utf8')).toMatch(/accounting:\s*Calculator/)
    expect(readFileSync('src/components/integrations/integrations-page.tsx', 'utf8')).toMatch(/accounting:\s*Calculator/)
    expect(readFileSync('src/components/integrations/integrations-page.tsx', 'utf8')).toMatch(/value:\s*'accounting',\s*label:\s*'Accounting'/)
  })
})

describe('quickbooks connector OAuth2 refresh-token flow', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('exchanges the refresh token for an access token before the first call, then uses the Bearer token on the API call', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('oauth.platform.intuit.com')) return { status: 200, json: { access_token: 'QB-BEARER', expires_in: 3600 } }
      return { status: 200, json: { Invoice: { Id: '1', TotalAmt: 100 } } }
    })
    const r = await quickbooksConnector.operations.get_invoice.execute(oauthCtx(QB_AUTH), { invoice_id: '1' })
    expect(r.error).toBeUndefined()
    // First call is the OAuth refresh.
    expect(captured[0]?.url).toBe('https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer')
    expect(captured[0]?.method).toBe('POST')
    expect(captured[0]?.body).toContain('grant_type=refresh_token')
    expect(captured[0]?.body).toContain('client_id=QB_CLIENT_ID')
    expect(captured[0]?.body).toContain('client_secret=QB_CLIENT_SECRET')
    expect(captured[0]?.body).toContain('refresh_token=QB_REFRESH')
    // Second call carries the Bearer token and includes the realm id.
    expect(captured[1]?.url).toBe('https://quickbooks.api.intuit.com/v3/company/1231457/invoice/1')
    expect(captured[1]?.headers['Authorization']).toBe('Bearer QB-BEARER')
  })

  it('returns an error without making the API call when OAuth credentials are missing', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const r = await quickbooksConnector.operations.get_invoice.execute(oauthCtx({ realmId: '1' }), { invoice_id: '1' })
    expect(r.error).toBe('QuickBooks OAuth credentials are required (clientId, clientSecret, refreshToken — store them on the credential)')
    expect(called).toBe(false)
  })

  it('surfaces an OAuth failure with the upstream error message', async () => {
    stubFetch(() => ({ status: 400, json: { error: 'invalid_grant' } }))
    const r = await quickbooksConnector.operations.get_invoice.execute(oauthCtx(QB_AUTH), { invoice_id: '1' })
    expect(r.error).toBe('invalid_grant')
  })

  it('returns an error when realm_id is missing', async () => {
    stubFetch(() => ({ status: 200, json: { access_token: 'QB-BEARER', expires_in: 3600 } }))
    const r = await quickbooksConnector.operations.get_invoice.execute(
      oauthCtx({ clientId: 'a', clientSecret: 'b', refreshToken: 'c' }),
      { invoice_id: '1' },
    )
    expect(r.error).toBe('realm_id is required (the QuickBooks company id)')
  })
})

describe('quickbooks connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('list_invoices uses the QBO query API with MAXRESULTS clamped to 1000', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('oauth.platform.intuit.com')) return { status: 200, json: { access_token: 'QB-BEARER', expires_in: 3600 } }
      return { status: 200, json: { QueryResponse: { Invoice: [{ Id: '1' }, { Id: '2' }] } } }
    })
    const r = await quickbooksConnector.operations.list_invoices.execute(oauthCtx(QB_AUTH), { limit: 999999 })
    expect(r.error).toBeUndefined()
    expect((r.data as Record<string, unknown>).invoices).toEqual([{ Id: '1' }, { Id: '2' }])
    expect(captured[1]?.url).toContain('query=')
    expect(decodeURIComponent(captured[1]?.url || '')).toContain('MAXRESULTS 1000')
  })

  it('create_invoice sends a POST with the CustomerRef and Line array', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('oauth.platform.intuit.com')) return { status: 200, json: { access_token: 'QB-BEARER', expires_in: 3600 } }
      return { status: 200, json: { Invoice: { Id: '5' } } }
    })
    const r = await quickbooksConnector.operations.create_invoice.execute(oauthCtx(QB_AUTH), {
      customer_id: '11',
      line: [{ Amount: 100, DetailType: 'SalesItemLineDetail' }],
      currency: 'USD',
    })
    expect(r.error).toBeUndefined()
    expect(captured[1]?.method).toBe('POST')
    expect(captured[1]?.body).toContain('"CustomerRef":{"value":"11"}')
    expect(captured[1]?.body).toContain('"CurrencyRef":{"value":"USD"}')
    expect(captured[1]?.body).toContain('"Line":[')
  })

  it('create_invoice requires customer_id and line', async () => {
    stubFetch(() => ({ status: 200, json: { access_token: 'QB-BEARER', expires_in: 3600 } }))
    const r1 = await quickbooksConnector.operations.create_invoice.execute(oauthCtx(QB_AUTH), { line: [] })
    expect(r1.error).toBe('customer_id (or CustomerRef.value) is required')
    const r2 = await quickbooksConnector.operations.create_invoice.execute(oauthCtx(QB_AUTH), { customer_id: '11' })
    expect(r2.error).toBe('line (one or more Line items) is required')
  })

  it('create_payment sends a POST with TotalAmt and CustomerRef', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('oauth.platform.intuit.com')) return { status: 200, json: { access_token: 'QB-BEARER', expires_in: 3600 } }
      return { status: 200, json: { Payment: { Id: 'p1' } } }
    })
    const r = await quickbooksConnector.operations.create_payment.execute(oauthCtx(QB_AUTH), { customer_id: '11', total: 250 })
    expect(r.error).toBeUndefined()
    expect(captured[1]?.body).toContain('"TotalAmt":250')
    expect(captured[1]?.body).toContain('"CustomerRef":{"value":"11"}')
  })

  it('surfaces a QuickBooks Fault.Error[0].Message', async () => {
    stubFetch(call => {
      if (call.url.includes('oauth.platform.intuit.com')) return { status: 200, json: { access_token: 'QB-BEARER', expires_in: 3600 } }
      return { status: 400, json: { Fault: { Error: [{ Message: 'Invoice not found' }] } } }
    })
    const r = await quickbooksConnector.operations.get_invoice.execute(oauthCtx(QB_AUTH), { invoice_id: 'BAD' })
    expect(r.error).toBe('Invoice not found')
  })

  it('testConnection returns true on a valid OAuth exchange and a 200 from the API', async () => {
    stubFetch(call => {
      if (call.url.includes('oauth.platform.intuit.com')) return { status: 200, json: { access_token: 'QB-BEARER', expires_in: 3600 } }
      return { status: 200, json: { QueryResponse: { Customer: [] } } }
    })
    expect(await quickbooksConnector.testConnection!(oauthCtx(QB_AUTH))).toBe(true)
  })

  it('testConnection returns false on an OAuth failure', async () => {
    stubFetch(() => ({ status: 401, json: { error: 'invalid_grant' } }))
    expect(await quickbooksConnector.testConnection!(oauthCtx(QB_AUTH))).toBe(false)
  })
})

// ─── Xero ────────────────────────────────────────────────────────────────

describe('xero connector registration', () => {
  it('is registered under the key xero', () => {
    const c = listConnectors().find(c => c.key === 'xero')
    expect(c).toBeDefined()
    expect(c?.name).toBe('Xero')
  })

  it('exposes the 6 operations the templates need', () => {
    expect(listOperations('xero').sort()).toEqual(['create_invoice', 'create_payment', 'get_contact', 'get_invoice', 'list_contacts', 'list_invoices'].sort())
  })

  it('connector-sdk manifest lists xero with oauth2 auth and the accounting category', () => {
    const m = loadIntegrationManifest('xero')
    expect(m).toBeDefined()
    expect(m?.category).toBe('accounting')
    expect(m?.authTypes).toEqual(['oauth2'])
    expect(m?.operations.length).toBe(6)
    expect(m?.inputFields.find(f => f.name === 'tenantId')?.required).toBe(true)
  })

  it('automation hub legacy catalog includes xero under Accounting', async () => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')).toMatch(/key:'xero',\s*name:'Xero',\s*category:'Accounting'/)
  })
})

describe('xero connector OAuth2 refresh-token flow', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('exchanges the refresh token via Basic auth (clientId:clientSecret), then carries Bearer + Xero-tenant-id on the API call', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('identity.xero.com')) return { status: 200, json: { access_token: 'XERO-BEARER', expires_in: 1800 } }
      return { status: 200, json: { Invoices: [{ InvoiceID: 'i1' }] } }
    })
    const r = await xeroConnector.operations.get_invoice.execute(oauthCtx(XERO_AUTH), { invoice_id: 'i1' })
    expect(r.error).toBeUndefined()
    // First call is the OAuth refresh — Basic auth.
    expect(captured[0]?.url).toBe('https://identity.xero.com/connect/token')
    expect(captured[0]?.method).toBe('POST')
    expect(captured[0]?.headers['Authorization']).toMatch(/^Basic /)
    expect(captured[0]?.body).toContain('grant_type=refresh_token')
    expect(captured[0]?.body).toContain('refresh_token=XERO_REFRESH')
    // Second call carries Bearer + Xero-tenant-id.
    expect(captured[1]?.url).toBe('https://api.xero.com/api.xro/2.0/Invoices/i1')
    expect(captured[1]?.headers['Authorization']).toBe('Bearer XERO-BEARER')
    expect(captured[1]?.headers['Xero-tenant-id']).toBe('TENANT-XYZ')
  })

  it('returns an error without making the API call when OAuth credentials are missing', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const r = await xeroConnector.operations.get_invoice.execute(oauthCtx({ tenantId: 't1' }), { invoice_id: 'i1' })
    expect(r.error).toBe('Xero OAuth credentials are required (clientId, clientSecret, refreshToken — store them on the credential)')
    expect(called).toBe(false)
  })

  it('returns an error when tenant_id is missing', async () => {
    stubFetch(() => ({ status: 200, json: { access_token: 'XERO-BEARER', expires_in: 1800 } }))
    const r = await xeroConnector.operations.get_invoice.execute(
      oauthCtx({ clientId: 'a', clientSecret: 'b', refreshToken: 'c' }),
      { invoice_id: 'i1' },
    )
    expect(r.error).toBe('tenant_id is required (the Xero tenant id)')
  })

  it('surfaces an OAuth failure with the upstream error', async () => {
    stubFetch(() => ({ status: 400, json: { error: 'invalid_grant' } }))
    const r = await xeroConnector.operations.get_invoice.execute(oauthCtx(XERO_AUTH), { invoice_id: 'i1' })
    expect(r.error).toBe('invalid_grant')
  })
})

describe('xero connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('list_invoices clamps the page size to 100 and forwards Status', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('identity.xero.com')) return { status: 200, json: { access_token: 'XERO-BEARER', expires_in: 1800 } }
      return { status: 200, json: { Invoices: [] } }
    })
    await xeroConnector.operations.list_invoices.execute(oauthCtx(XERO_AUTH), { limit: 9999, status: 'AUTHORISED' })
    expect(captured[1]?.url).toContain('pageSize=100')
    expect(captured[1]?.url).toContain('Status=AUTHORISED')
  })

  it('create_invoice sends a POST wrapped in {Invoices:[...]} with Contact, LineItems, Type, Date', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('identity.xero.com')) return { status: 200, json: { access_token: 'XERO-BEARER', expires_in: 1800 } }
      return { status: 200, json: { Invoices: [{ InvoiceID: 'new1' }] } }
    })
    const r = await xeroConnector.operations.create_invoice.execute(oauthCtx(XERO_AUTH), {
      Contact: { ContactID: 'c1' },
      LineItems: [{ Description: 'Item', Quantity: 1, UnitAmount: 50 }],
      type: 'ACCREC',
      reference: 'order 1001',
      status: 'AUTHORISED',
    })
    expect(r.error).toBeUndefined()
    expect(captured[1]?.method).toBe('POST')
    expect(captured[1]?.url).toBe('https://api.xero.com/api.xro/2.0/Invoices')
    const body = JSON.parse(captured[1]?.body || '{}')
    expect(body.Invoices).toHaveLength(1)
    expect(body.Invoices[0].Contact).toEqual({ ContactID: 'c1' })
    expect(body.Invoices[0].Type).toBe('ACCREC')
    expect(body.Invoices[0].Reference).toBe('order 1001')
    expect(body.Invoices[0].Status).toBe('AUTHORISED')
  })

  it('create_invoice requires Contact and LineItems', async () => {
    stubFetch(() => ({ status: 200, json: { access_token: 'XERO-BEARER', expires_in: 1800 } }))
    const r1 = await xeroConnector.operations.create_invoice.execute(oauthCtx(XERO_AUTH), { LineItems: [] })
    expect(r1.error).toBe('Contact (with a ContactID or Name) is required')
    const r2 = await xeroConnector.operations.create_invoice.execute(oauthCtx(XERO_AUTH), { Contact: { ContactID: 'c1' } })
    expect(r2.error).toBe('LineItems (a non-empty array) is required')
    const r3 = await xeroConnector.operations.create_invoice.execute(oauthCtx(XERO_AUTH), { Contact: { ContactID: 'c1' }, LineItems: [] })
    expect(r3.error).toBe('LineItems (a non-empty array) is required')
  })

  it('create_payment sends a POST wrapped in {Payments:[...]}', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('identity.xero.com')) return { status: 200, json: { access_token: 'XERO-BEARER', expires_in: 1800 } }
      return { status: 200, json: { Payments: [{ PaymentID: 'p1' }] } }
    })
    await xeroConnector.operations.create_payment.execute(oauthCtx(XERO_AUTH), {
      invoice_id: 'i1',
      Account: { AccountID: 'a1' },
      amount: 100,
      reference: 'ref',
    })
    expect(captured[1]?.method).toBe('POST')
    expect(captured[1]?.url).toBe('https://api.xero.com/api.xro/2.0/Payments')
    const body = JSON.parse(captured[1]?.body || '{}')
    expect(body.Payments).toHaveLength(1)
    expect(body.Payments[0].Invoice).toEqual({ InvoiceID: 'i1' })
    expect(body.Payments[0].Account).toEqual({ AccountID: 'a1' })
    expect(body.Payments[0].Amount).toBe(100)
  })

  it('surfaces a Xero Elements[0].ValidationErrors[0].Message', async () => {
    stubFetch(call => {
      if (call.url.includes('identity.xero.com')) return { status: 200, json: { access_token: 'XERO-BEARER', expires_in: 1800 } }
      return { status: 400, json: { Elements: [{ ValidationErrors: [{ Message: 'AccountID is invalid' }] }] } }
    })
    const r = await xeroConnector.operations.create_payment.execute(oauthCtx(XERO_AUTH), { invoice_id: 'i1', Account: { AccountID: 'BAD' }, amount: 100 })
    expect(r.error).toBe('AccountID is invalid')
  })

  it('testConnection returns true on a valid OAuth exchange', async () => {
    stubFetch(call => {
      if (call.url.includes('identity.xero.com')) return { status: 200, json: { access_token: 'XERO-BEARER', expires_in: 1800 } }
      return { status: 200, json: { Contacts: [] } }
    })
    expect(await xeroConnector.testConnection!(oauthCtx(XERO_AUTH))).toBe(true)
  })

  it('testConnection returns false on an OAuth failure', async () => {
    stubFetch(() => ({ status: 401, json: { error: 'invalid_grant' } }))
    expect(await xeroConnector.testConnection!(oauthCtx(XERO_AUTH))).toBe(false)
  })
})
