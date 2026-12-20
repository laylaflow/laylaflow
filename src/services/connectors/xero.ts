import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/** Pull the first Xero validation message out of the Elements[].ValidationErrors[] shape, falling back to a top-level message. */
function xeroErrorMessage(data: unknown): string {
  if (!data || typeof data !== 'object') return ''
  const root = data as Record<string, unknown>
  const elements = root.Elements
  if (Array.isArray(elements) && elements.length > 0) {
    const first = elements[0]
    if (first && typeof first === 'object') {
      const validationErrors = (first as Record<string, unknown>).ValidationErrors
      if (Array.isArray(validationErrors) && validationErrors.length > 0) {
        const err = validationErrors[0]
        if (err && typeof err === 'object') {
          const message = (err as Record<string, unknown>).Message
          if (typeof message === 'string') return message
        }
      }
    }
  }
  const message = root.message
  return typeof message === 'string' ? message : ''
}

/**
 * Xero workflow connector — lets a LaylaFlow workflow read and write
 * accounting data on the customer's Xero tenant (invoices, contacts,
 * payments, accounts). The customer stores their own Xero app credentials
 * (client_id, client_secret, refresh_token, tenant_id) in the connector
 * credential; the connector refreshes the access token on every call.
 *
 * Auth: OAuth2 refresh-token flow. The credential vault stores:
 *   - clientId: the customer's Xero app client id
 *   - clientSecret: the customer's Xero app client secret
 *   - refreshToken: a long-lived refresh token (Xero refresh tokens last 60 days)
 *   - tenantId: the Xero tenant id (sent as the Xero-tenant-id header)
 * API: https://developer.xero.com/documentation/api/
 *
 * Operations cover the 150-template library's needs: get_invoice,
 * list_invoices, create_invoice, get_contact, list_contacts,
 * create_payment.
 */
const xeroConnector: ConnectorDefinition = {
  key: 'xero',
  name: 'Xero',
  operations: {
    get_invoice: {
      name: 'Get Invoice',
      description: 'Get a single Xero invoice by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const invoiceId = String(input.invoice_id || '')
        if (!invoiceId) return { data: null, error: 'invoice_id is required' }
        const token = await refreshXeroToken(ctx)
        if (typeof token !== 'string') return token
        const tenantId = String((ctx.auth as Record<string, unknown>).tenantId || (ctx.auth as Record<string, unknown>).tenant_id || '')
        if (!tenantId) return { data: null, error: 'tenant_id is required (the Xero tenant id)' }

        try {
          const response = await fetchWithoutRedirects(`https://api.xero.com/api.xro/2.0/Invoices/${encodeURIComponent(invoiceId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, 'Xero-tenant-id': tenantId, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = xeroErrorMessage(data)
            return { data, error: msg || `Xero API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { invoices: (data as Record<string, unknown>).Invoices || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Xero request failed' }
        }
      },
    },
    list_invoices: {
      name: 'List Invoices',
      description: 'List recent Xero invoices (max 100 per page; Xero caps page size at 100)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshXeroToken(ctx)
        if (typeof token !== 'string') return token
        const tenantId = String((ctx.auth as Record<string, unknown>).tenantId || (ctx.auth as Record<string, unknown>).tenant_id || '')
        if (!tenantId) return { data: null, error: 'tenant_id is required (the Xero tenant id)' }
        const limit = clampPageSize(input.limit || input.page_size, { fallback: 100, max: 100 })
        const params = new URLSearchParams({ page: '1', pageSize: String(limit) })
        if (input.status) params.set('Status', String(input.status))

        try {
          const response = await fetchWithoutRedirects(`https://api.xero.com/api.xro/2.0/Invoices?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, 'Xero-tenant-id': tenantId, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = xeroErrorMessage(data)
            return { data, error: msg || `Xero API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { invoices: (data as Record<string, unknown>).Invoices || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Xero request failed' }
        }
      },
    },
    create_invoice: {
      name: 'Create Invoice',
      description: 'Create a Xero invoice. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshXeroToken(ctx)
        if (typeof token !== 'string') return token
        const tenantId = String((ctx.auth as Record<string, unknown>).tenantId || (ctx.auth as Record<string, unknown>).tenant_id || '')
        if (!tenantId) return { data: null, error: 'tenant_id is required (the Xero tenant id)' }
        const contact = input.Contact || input.contact
        if (!contact) return { data: null, error: 'Contact (with a ContactID or Name) is required' }
        const lineItems = input.LineItems || input.line_items
        if (!Array.isArray(lineItems) || lineItems.length === 0) return { data: null, error: 'LineItems (a non-empty array) is required' }

        const body: Record<string, unknown> = {
          Type: String(input.type || 'ACCREC'),
          Contact: contact,
          LineItems: lineItems,
          Date: String(input.date || new Date().toISOString().slice(0, 10)),
          DueDate: String(input.due_date || new Date().toISOString().slice(0, 10)),
        }
        if (input.reference) body.Reference = String(input.reference)
        if (input.status) body.Status = String(input.status)

        try {
          const response = await fetchWithoutRedirects('https://api.xero.com/api.xro/2.0/Invoices', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Xero-tenant-id': tenantId, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ Invoices: [body] }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = xeroErrorMessage(data)
            return { data, error: msg || `Xero API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { invoices: (data as Record<string, unknown>).Invoices || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Xero request failed' }
        }
      },
    },
    get_contact: {
      name: 'Get Contact',
      description: 'Get a single Xero contact by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const contactId = String(input.contact_id || '')
        if (!contactId) return { data: null, error: 'contact_id is required' }
        const token = await refreshXeroToken(ctx)
        if (typeof token !== 'string') return token
        const tenantId = String((ctx.auth as Record<string, unknown>).tenantId || (ctx.auth as Record<string, unknown>).tenant_id || '')
        if (!tenantId) return { data: null, error: 'tenant_id is required (the Xero tenant id)' }

        try {
          const response = await fetchWithoutRedirects(`https://api.xero.com/api.xro/2.0/Contacts/${encodeURIComponent(contactId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, 'Xero-tenant-id': tenantId, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = xeroErrorMessage(data)
            return { data, error: msg || `Xero API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contacts: (data as Record<string, unknown>).Contacts || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Xero request failed' }
        }
      },
    },
    list_contacts: {
      name: 'List Contacts',
      description: 'List recent Xero contacts (max 100 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshXeroToken(ctx)
        if (typeof token !== 'string') return token
        const tenantId = String((ctx.auth as Record<string, unknown>).tenantId || (ctx.auth as Record<string, unknown>).tenant_id || '')
        if (!tenantId) return { data: null, error: 'tenant_id is required (the Xero tenant id)' }
        const limit = clampPageSize(input.limit || input.page_size, { fallback: 100, max: 100 })

        try {
          const response = await fetchWithoutRedirects(`https://api.xero.com/api.xro/2.0/Contacts?page=1&pageSize=${limit}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, 'Xero-tenant-id': tenantId, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = xeroErrorMessage(data)
            return { data, error: msg || `Xero API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contacts: (data as Record<string, unknown>).Contacts || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Xero request failed' }
        }
      },
    },
    create_payment: {
      name: 'Create Payment',
      description: 'Record a Xero payment against an invoice. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshXeroToken(ctx)
        if (typeof token !== 'string') return token
        const tenantId = String((ctx.auth as Record<string, unknown>).tenantId || (ctx.auth as Record<string, unknown>).tenant_id || '')
        if (!tenantId) return { data: null, error: 'tenant_id is required (the Xero tenant id)' }
        const invoiceId = String(input.invoice_id || ((input.Invoice as Record<string, unknown> | undefined)?.InvoiceID as string) || '')
        if (!invoiceId) return { data: null, error: 'invoice_id (or Invoice.InvoiceID) is required' }
        const account = input.Account || input.account
        if (!account) return { data: null, error: 'Account (with an AccountID) is required' }
        const amount = input.amount || input.Amount
        if (amount === undefined || amount === null) return { data: null, error: 'amount (the payment amount) is required' }

        const body: Record<string, unknown> = {
          Invoice: { InvoiceID: String(invoiceId) },
          Account: account,
          Amount: Number(amount),
          Date: String(input.date || new Date().toISOString().slice(0, 10)),
        }
        if (input.reference) body.Reference = String(input.reference)

        try {
          const response = await fetchWithoutRedirects('https://api.xero.com/api.xro/2.0/Payments', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Xero-tenant-id': tenantId, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ Payments: [body] }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = xeroErrorMessage(data)
            return { data, error: msg || `Xero API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { payments: (data as Record<string, unknown>).Payments || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Xero request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = await refreshXeroToken(ctx)
    if (typeof token !== 'string') return false
    const tenantId = String((ctx.auth as Record<string, unknown>).tenantId || (ctx.auth as Record<string, unknown>).tenant_id || '')
    if (!tenantId) return false
    try {
      const response = await fetchWithoutRedirects('https://api.xero.com/api.xro/2.0/Contacts?page=1&pageSize=1', {
        headers: { Authorization: `Bearer ${token}`, 'Xero-tenant-id': tenantId, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('xero', probeError)
      return false
    }
  },
}

/** Exchanges the refresh token for a fresh access token. */
export async function refreshXeroToken(ctx: ConnectorContext): Promise<string | ConnectorResponse> {
  const clientId = String((ctx.auth as Record<string, unknown>).clientId || (ctx.auth as Record<string, unknown>).client_id || '')
  const clientSecret = String((ctx.auth as Record<string, unknown>).clientSecret || (ctx.auth as Record<string, unknown>).client_secret || '')
  const refreshToken = String((ctx.auth as Record<string, unknown>).refreshToken || (ctx.auth as Record<string, unknown>).refresh_token || '')
  if (!clientId || !clientSecret || !refreshToken) {
    return { data: null, error: 'Xero OAuth credentials are required (clientId, clientSecret, refreshToken — store them on the credential)' }
  }
  try {
    const response = await fetchWithoutRedirects('https://identity.xero.com/connect/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }).toString(),
      signal: ctx.signal ?? AbortSignal.timeout(15000),
    })
    const data = await readBoundedJson(response)
    if (!response.ok) {
      const msg = (data as Record<string, unknown>)?.error as string || (data as Record<string, unknown>)?.message as string
      return { data: null, error: msg || `Xero OAuth error ${response.status}` }
    }
    const accessToken = (data as Record<string, unknown>).access_token
    const rotated = (data as Record<string, unknown>).refresh_token
    if (typeof rotated === 'string' && rotated && rotated !== refreshToken) {
      // Xero issues a NEW refresh token on every refresh; keep the stored one current.
      await ctx.persistCredentialFields?.({ refresh_token: rotated })
    }
    return typeof accessToken === 'string' ? accessToken : { data: null, error: 'Xero OAuth did not return an access token' }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'Xero OAuth request failed' }
  }
}

export default xeroConnector
