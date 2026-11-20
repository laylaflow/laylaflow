import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Deel global payroll connector — uses an API key in the Authorization
 * Bearer header. API: https://developer.deel.com/
 *
 * Deel's v2 API base URL is https://api.deel.com/v2 — operations prepend
 * the v2 version segment from the prompt's documented paths.
 */
const DEEL_BASE = 'https://api.deel.com'

function deelToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

function deelHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

const deelConnector: ConnectorDefinition = {
  key: 'deel',
  name: 'Deel',
  operations: {
    list_contracts: {
      name: 'List Contracts',
      description: 'List Deel contracts',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = deelToken(ctx)
        if (!token) return { data: null, error: 'Deel API key is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 200 })
        const params = new URLSearchParams({ per_page: String(limit) })
        if (input.page) params.set('page', String(input.page))
        if (input.status) params.set('status', String(input.status))
        try {
          const response = await fetchWithoutRedirects(`${DEEL_BASE}/v2/contracts?${params.toString()}`, {
            method: 'GET',
            headers: deelHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Deel API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contracts: Array.isArray(data) ? data : ((data as Record<string, unknown>).data || []) } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Deel request failed' } }
      },
    },
    get_contract: {
      name: 'Get Contract',
      description: 'Get a single Deel contract by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = deelToken(ctx)
        if (!token) return { data: null, error: 'Deel API key is required' }
        const contractId = String(input.contract_id || '')
        if (!contractId) return { data: null, error: 'contract_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${DEEL_BASE}/v2/contracts/${encodeURIComponent(contractId)}`, {
            method: 'GET',
            headers: deelHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Deel API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contract: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Deel request failed' } }
      },
    },
    list_workers: {
      name: 'List Workers',
      description: 'List Deel workers (employees/contractors)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = deelToken(ctx)
        if (!token) return { data: null, error: 'Deel API key is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 200 })
        const params = new URLSearchParams({ per_page: String(limit) })
        if (input.page) params.set('page', String(input.page))
        if (input.contract_id) params.set('contract_id', String(input.contract_id))
        try {
          const response = await fetchWithoutRedirects(`${DEEL_BASE}/v2/workers?${params.toString()}`, {
            method: 'GET',
            headers: deelHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Deel API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { workers: Array.isArray(data) ? data : ((data as Record<string, unknown>).data || []) } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Deel request failed' } }
      },
    },
    get_worker: {
      name: 'Get Worker',
      description: 'Get a single Deel worker by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = deelToken(ctx)
        if (!token) return { data: null, error: 'Deel API key is required' }
        const workerId = String(input.worker_id || '')
        if (!workerId) return { data: null, error: 'worker_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${DEEL_BASE}/v2/workers/${encodeURIComponent(workerId)}`, {
            method: 'GET',
            headers: deelHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Deel API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { worker: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Deel request failed' } }
      },
    },
    list_payments: {
      name: 'List Payments',
      description: 'List Deel payments',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = deelToken(ctx)
        if (!token) return { data: null, error: 'Deel API key is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 200 })
        const params = new URLSearchParams({ per_page: String(limit) })
        if (input.page) params.set('page', String(input.page))
        if (input.status) params.set('status', String(input.status))
        try {
          const response = await fetchWithoutRedirects(`${DEEL_BASE}/v2/payments?${params.toString()}`, {
            method: 'GET',
            headers: deelHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Deel API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { payments: Array.isArray(data) ? data : ((data as Record<string, unknown>).data || []) } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Deel request failed' } }
      },
    },
    create_payment: {
      name: 'Create Payment',
      description: 'Create a Deel payment (kicks off a payroll run). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = deelToken(ctx)
        if (!token) return { data: null, error: 'Deel API key is required' }
        const body: Record<string, unknown> = {}
        if (input.contract_id) body.contract_id = String(input.contract_id)
        if (input.amount) body.amount = Number(input.amount)
        if (input.currency) body.currency = String(input.currency)
        if (input.period_start) body.period_start = String(input.period_start)
        if (input.period_end) body.period_end = String(input.period_end)
        if (input.notes) body.notes = String(input.notes)
        if (input.bonus && typeof input.bonus === 'object') body.bonus = input.bonus
        if (!body.contract_id) return { data: null, error: 'contract_id is required to create a payment' }
        try {
          const response = await fetchWithoutRedirects(`${DEEL_BASE}/v2/payments`, {
            method: 'POST',
            headers: deelHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Deel API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { payment: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Deel request failed' } }
      },
    },
    list_invoices: {
      name: 'List Invoices',
      description: 'List Deel invoices',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = deelToken(ctx)
        if (!token) return { data: null, error: 'Deel API key is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 200 })
        const params = new URLSearchParams({ per_page: String(limit) })
        if (input.page) params.set('page', String(input.page))
        if (input.status) params.set('status', String(input.status))
        try {
          const response = await fetchWithoutRedirects(`${DEEL_BASE}/v2/invoices?${params.toString()}`, {
            method: 'GET',
            headers: deelHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Deel API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { invoices: Array.isArray(data) ? data : ((data as Record<string, unknown>).data || []) } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Deel request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = deelToken(ctx)
    if (!token) return false
    try {
      // Deel exposes a /v2/contracts endpoint with a tiny per_page to verify auth.
      const response = await fetchWithoutRedirects(`${DEEL_BASE}/v2/contracts?per_page=1`, {
        headers: deelHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('deel', probeError); return false }
  },
}

export default deelConnector
