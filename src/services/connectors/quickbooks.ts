import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * QuickBooks Online workflow connector — lets a LaylaFlow workflow read and
 * write accounting data on the customer's QuickBooks company (invoices,
 * customers, payments). The customer stores their own QuickBooks app
 * credentials (client_id, client_secret, refresh_token, realm_id) in the
 * connector credential; the connector refreshes the access token on every
 * call.
 *
 * Auth: OAuth2 refresh-token flow. The credential vault stores:
 *   - clientId: the customer's QuickBooks app client id
 *   - clientSecret: the customer's QuickBooks app client secret
 *   - refreshToken: a long-lived refresh token (QuickBooks refresh tokens
 *     last 100 days; a rotated token is saved through ctx.persistCredentialFields —
 *     the customer must update their credential when it expires)
 *   - realmId: the QuickBooks company id (the API URL path includes it)
 * API: https://developer.intuit.com/app/developer/qbo/docs/api
 *
 * Operations cover the 150-template library's needs: get_invoice,
 * list_invoices, create_invoice, get_customer, list_customers,
 * create_payment.
 *
 * NOTE: QuickBooks has separate Sandbox and Production environments. Production is the default;
 * a credential with `environment: "sandbox"` talks to the Intuit sandbox instead.
 */

/** API address for the credential's QuickBooks environment (production unless it says "sandbox"). */
export function quickbooksApiBase(ctx: Pick<ConnectorContext, 'auth'>): string {
  const environment = String((ctx.auth as unknown as Record<string, unknown>).environment || '').trim().toLowerCase()
  return environment === 'sandbox' ? 'https://sandbox-quickbooks.api.intuit.com' : 'https://quickbooks.api.intuit.com'
}

/** Pull the first QuickBooks error message out of a Fault.Error[] shape, falling back to a top-level message. */
function quickbooksErrorMessage(data: unknown): string {
  if (!data || typeof data !== 'object') return ''
  const root = data as Record<string, unknown>
  const fault = root.Fault
  if (fault && typeof fault === 'object') {
    const errors = (fault as Record<string, unknown>).Error
    if (Array.isArray(errors) && errors.length > 0) {
      const first = errors[0]
      if (first && typeof first === 'object') {
        const message = (first as Record<string, unknown>).Message
        if (typeof message === 'string') return message
      }
    }
  }
  const message = root.message
  return typeof message === 'string' ? message : ''
}

const quickbooksConnector: ConnectorDefinition = {
  key: 'quickbooks',
  name: 'QuickBooks',
  operations: {
    get_invoice: {
      name: 'Get Invoice',
      description: 'Get a single QuickBooks invoice by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const invoiceId = String(input.invoice_id || '')
        if (!invoiceId) return { data: null, error: 'invoice_id is required' }
        const token = await refreshQuickBooksToken(ctx)
        if (typeof token !== 'string') return token
        const realmId = String((ctx.auth as Record<string, unknown>).realmId || (ctx.auth as Record<string, unknown>).realm_id || '')
        if (!realmId) return { data: null, error: 'realm_id is required (the QuickBooks company id)' }

        try {
          const response = await fetchWithoutRedirects(`${quickbooksApiBase(ctx)}/v3/company/${encodeURIComponent(realmId)}/invoice/${encodeURIComponent(invoiceId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = quickbooksErrorMessage(data) || `QuickBooks API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).Invoice }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'QuickBooks request failed' }
        }
      },
    },
    list_invoices: {
      name: 'List Invoices',
      description: 'List recent QuickBooks invoices (max 1000 per page; uses the QBO query API)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshQuickBooksToken(ctx)
        if (typeof token !== 'string') return token
        const realmId = String((ctx.auth as Record<string, unknown>).realmId || (ctx.auth as Record<string, unknown>).realm_id || '')
        if (!realmId) return { data: null, error: 'realm_id is required (the QuickBooks company id)' }
        const limit = clampPageSize(input.limit, { fallback: 100, max: 1000 })
        const query = `SELECT * FROM Invoice MAXRESULTS ${limit}`

        try {
          const url = `${quickbooksApiBase(ctx)}/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent(query)}`
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = quickbooksErrorMessage(data) || `QuickBooks API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const queryResponse = (data as Record<string, unknown>).QueryResponse as Record<string, unknown> | undefined
          return { data: { invoices: queryResponse?.Invoice || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'QuickBooks request failed' }
        }
      },
    },
    create_invoice: {
      name: 'Create Invoice',
      description: 'Create a QuickBooks invoice. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshQuickBooksToken(ctx)
        if (typeof token !== 'string') return token
        const realmId = String((ctx.auth as Record<string, unknown>).realmId || (ctx.auth as Record<string, unknown>).realm_id || '')
        if (!realmId) return { data: null, error: 'realm_id is required (the QuickBooks company id)' }
        const customerRef = String(input.customer_id || ((input.CustomerRef as Record<string, unknown> | undefined)?.value as string) || '')
        if (!customerRef) return { data: null, error: 'customer_id (or CustomerRef.value) is required' }
        const line = input.line || input.Line
        if (!line) return { data: null, error: 'line (one or more Line items) is required' }

        const body: Record<string, unknown> = {
          Line: Array.isArray(line) ? line : [line],
          CustomerRef: { value: String(customerRef) },
        }
        if (input.currency) body.CurrencyRef = { value: String(input.currency) }
        if (input.private_note) body.PrivateNote = String(input.private_note)

        try {
          const url = `${quickbooksApiBase(ctx)}/v3/company/${encodeURIComponent(realmId)}/invoice`
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = quickbooksErrorMessage(data) || `QuickBooks API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).Invoice }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'QuickBooks request failed' }
        }
      },
    },
    get_customer: {
      name: 'Get Customer',
      description: 'Get a single QuickBooks customer by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const customerId = String(input.customer_id || '')
        if (!customerId) return { data: null, error: 'customer_id is required' }
        const token = await refreshQuickBooksToken(ctx)
        if (typeof token !== 'string') return token
        const realmId = String((ctx.auth as Record<string, unknown>).realmId || (ctx.auth as Record<string, unknown>).realm_id || '')
        if (!realmId) return { data: null, error: 'realm_id is required (the QuickBooks company id)' }

        try {
          const response = await fetchWithoutRedirects(`${quickbooksApiBase(ctx)}/v3/company/${encodeURIComponent(realmId)}/customer/${encodeURIComponent(customerId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = quickbooksErrorMessage(data) || `QuickBooks API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).Customer }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'QuickBooks request failed' }
        }
      },
    },
    list_customers: {
      name: 'List Customers',
      description: 'List recent QuickBooks customers (max 1000 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshQuickBooksToken(ctx)
        if (typeof token !== 'string') return token
        const realmId = String((ctx.auth as Record<string, unknown>).realmId || (ctx.auth as Record<string, unknown>).realm_id || '')
        if (!realmId) return { data: null, error: 'realm_id is required (the QuickBooks company id)' }
        const limit = clampPageSize(input.limit, { fallback: 100, max: 1000 })
        const query = `SELECT * FROM Customer MAXRESULTS ${limit}`

        try {
          const url = `${quickbooksApiBase(ctx)}/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent(query)}`
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = quickbooksErrorMessage(data) || `QuickBooks API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const queryResponse = (data as Record<string, unknown>).QueryResponse as Record<string, unknown> | undefined
          return { data: { customers: queryResponse?.Customer || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'QuickBooks request failed' }
        }
      },
    },
    create_payment: {
      name: 'Create Payment',
      description: 'Record a QuickBooks payment against an invoice. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshQuickBooksToken(ctx)
        if (typeof token !== 'string') return token
        const realmId = String((ctx.auth as Record<string, unknown>).realmId || (ctx.auth as Record<string, unknown>).realm_id || '')
        if (!realmId) return { data: null, error: 'realm_id is required (the QuickBooks company id)' }
        const customerRef = String(input.customer_id || ((input.CustomerRef as Record<string, unknown> | undefined)?.value as string) || '')
        if (!customerRef) return { data: null, error: 'customer_id (or CustomerRef.value) is required' }
        const amount = input.total ?? input.Total
        if (amount === undefined || amount === null) return { data: null, error: 'total (the payment amount) is required' }

        const body: Record<string, unknown> = {
          TotalAmt: Number(amount),
          CustomerRef: { value: String(customerRef) },
        }
        if (input.currency) body.CurrencyRef = { value: String(input.currency) }
        if (input.private_note) body.PrivateNote = String(input.private_note)

        try {
          const url = `${quickbooksApiBase(ctx)}/v3/company/${encodeURIComponent(realmId)}/payment`
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = quickbooksErrorMessage(data) || `QuickBooks API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).Payment }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'QuickBooks request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = await refreshQuickBooksToken(ctx)
    if (typeof token !== 'string') return false
    const realmId = String((ctx.auth as Record<string, unknown>).realmId || (ctx.auth as Record<string, unknown>).realm_id || '')
    if (!realmId) return false
    try {
      const url = `${quickbooksApiBase(ctx)}/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent('SELECT * FROM Customer MAXRESULTS 1')}`
      const response = await fetchWithoutRedirects(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('quickbooks', probeError)
      return false
    }
  },
}

/** Exchanges the refresh token for a fresh access token. Returns the token string on success, or a ConnectorResponse-shaped error on failure. */
export async function refreshQuickBooksToken(ctx: ConnectorContext): Promise<string | ConnectorResponse> {
  const clientId = String((ctx.auth as Record<string, unknown>).clientId || (ctx.auth as Record<string, unknown>).client_id || '')
  const clientSecret = String((ctx.auth as Record<string, unknown>).clientSecret || (ctx.auth as Record<string, unknown>).client_secret || '')
  const refreshToken = String((ctx.auth as Record<string, unknown>).refreshToken || (ctx.auth as Record<string, unknown>).refresh_token || '')
  if (!clientId || !clientSecret || !refreshToken) {
    return { data: null, error: 'QuickBooks OAuth credentials are required (clientId, clientSecret, refreshToken — store them on the credential)' }
  }
  try {
    const response = await fetchWithoutRedirects('https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
      }).toString(),
      signal: ctx.signal ?? AbortSignal.timeout(15000),
    })
    const data = await readBoundedJson(response)
    if (!response.ok) {
      const msg = String((data as Record<string, unknown>)?.error || (data as Record<string, unknown>)?.message || '')
      return { data: null, error: msg || `QuickBooks OAuth error ${response.status}` }
    }
    const accessToken = (data as Record<string, unknown>).access_token
    const rotated = (data as Record<string, unknown>).refresh_token
    if (typeof rotated === 'string' && rotated && rotated !== refreshToken) {
      // QuickBooks issues a NEW refresh token on every refresh; keep the stored one current.
      await ctx.persistCredentialFields?.({ refresh_token: rotated })
    }
    return typeof accessToken === 'string' ? accessToken : { data: null, error: 'QuickBooks OAuth did not return an access token' }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'QuickBooks OAuth request failed' }
  }
}

export default quickbooksConnector
