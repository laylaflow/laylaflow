import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Zoho Books connector — accounting (invoices, estimates, customers). Uses
 * OAuth2 access tokens like the Zoho CRM connector; the organization id
 * (from the Zoho Books settings URL) is read from the credential's
 * organization_id field or the operation input, and the data center is
 * derived from the credential's region field.
 * API: https://www.zoho.com/books/api/v3/
 */
function zohoBooksBase(ctx: ConnectorContext): string {
  const region = String((ctx.auth as Record<string, unknown>).region || (ctx.auth as Record<string, unknown>).dc || 'com')
  switch (region) {
    case 'eu': return 'https://www.zohoapis.eu/books/v3'
    case 'in': return 'https://www.zohoapis.in/books/v3'
    case 'au': return 'https://www.zohoapis.com.au/books/v3'
    case 'sa': return 'https://www.zohoapis.sa/books/v3'
    case 'com':
    default: return 'https://www.zohoapis.com/books/v3'
  }
}

function organizationId(ctx: ConnectorContext, input: Record<string, unknown>): string {
  return String(input.organization_id || (ctx.auth as Record<string, unknown>).organization_id || '')
}

function booksError(data: unknown, status: number): string {
  const detail = (data as Record<string, unknown> | null)?.message
  return (typeof detail === 'string' && detail) || `Zoho Books API error ${status}`
}

const zohoBooksConnector: ConnectorDefinition = {
  key: 'zoho_books',
  name: 'Zoho Books',
  operations: {
    list_invoices: {
      name: 'List Invoices',
      description: 'List invoices in the organization',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Zoho Books OAuth access token is required' }
        const orgId = organizationId(ctx, input)
        if (!orgId) return { data: null, error: 'organization_id is required (credential field or input)' }
        const page = clampPageSize(input.per_page, { fallback: 25, max: 200 })
        try {
          const response = await fetchWithoutRedirects(`${zohoBooksBase(ctx)}/invoices?organization_id=${encodeURIComponent(orgId)}&per_page=${page}`, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: booksError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { invoices: (data as Record<string, unknown>).invoices || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Zoho Books request failed' } }
      },
    },
    get_invoice: {
      name: 'Get Invoice',
      description: 'Get an invoice by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Zoho Books OAuth access token is required' }
        const orgId = organizationId(ctx, input)
        if (!orgId) return { data: null, error: 'organization_id is required (credential field or input)' }
        const invoiceId = String(input.invoice_id || '')
        if (!invoiceId) return { data: null, error: 'invoice_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${zohoBooksBase(ctx)}/invoices/${encodeURIComponent(invoiceId)}?organization_id=${encodeURIComponent(orgId)}`, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: booksError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { invoice: (data as Record<string, unknown>).invoice ?? null } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Zoho Books request failed' } }
      },
    },
    create_invoice: {
      name: 'Create Invoice',
      description: 'Create an invoice for a customer. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Zoho Books OAuth access token is required' }
        const orgId = organizationId(ctx, input)
        if (!orgId) return { data: null, error: 'organization_id is required (credential field or input)' }
        const customerId = String(input.customer_id || '')
        if (!customerId) return { data: null, error: 'customer_id is required' }
        if (!Array.isArray(input.line_items) || (input.line_items as unknown[]).length === 0) {
          return { data: null, error: 'line_items (array of { item_id? , name, rate, quantity }) is required' }
        }
        const invoice: Record<string, unknown> = { customer_id: customerId, line_items: input.line_items }
        if (input.invoice_number) invoice.invoice_number = String(input.invoice_number)
        if (input.notes) invoice.notes = String(input.notes)
        try {
          const response = await fetchWithoutRedirects(`${zohoBooksBase(ctx)}/invoices?organization_id=${encodeURIComponent(orgId)}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(invoice),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: booksError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const created = (data as Record<string, unknown>).invoice as Record<string, unknown> | undefined
          return { data: { invoiceId: created?.invoice_id ?? null, number: created?.invoice_number ?? null } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Zoho Books create invoice failed' } }
      },
    },
    list_customers: {
      name: 'List Customers',
      description: 'List customers (contacts) in the organization',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Zoho Books OAuth access token is required' }
        const orgId = organizationId(ctx, input)
        if (!orgId) return { data: null, error: 'organization_id is required (credential field or input)' }
        const page = clampPageSize(input.per_page, { fallback: 25, max: 200 })
        try {
          const response = await fetchWithoutRedirects(`${zohoBooksBase(ctx)}/contacts?organization_id=${encodeURIComponent(orgId)}&per_page=${page}`, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: booksError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { customers: (data as Record<string, unknown>).contacts || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Zoho Books request failed' } }
      },
    },
  },

  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) return false
    try {
      const orgId = organizationId(ctx, {})
      const url = orgId
        ? `${zohoBooksBase(ctx)}/invoices?organization_id=${encodeURIComponent(orgId)}&per_page=1`
        : `${zohoBooksBase(ctx)}/organizations`
      const response = await fetchWithoutRedirects(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('zoho_books', probeError); return false }
  },
}

export default zohoBooksConnector
