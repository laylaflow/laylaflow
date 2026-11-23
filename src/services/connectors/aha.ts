import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Aha! connector — uses a Bearer API token.
 * API: https://www.aha.io/api
 */
const AHA_BASE = 'https://secure.aha.io/api/v1'

function ahaToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

function ahaHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function ahaError(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Aha! API error ${status}`
}

const ahaConnector: ConnectorDefinition = {
  key: 'aha',
  name: 'Aha!',
  operations: {
    list_ideas: {
      name: 'List Ideas',
      description: 'List ideas for an Aha! product',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ahaToken(ctx)
        if (!token) return { data: null, error: 'Aha! API token is required' }
        const productId = String(input.product_id || '')
        if (!productId) return { data: null, error: 'product_id is required' }
        const perPage = clampPageSize(Number(input.per_page || 25), { fallback: 25, max: 200 })
        const params = new URLSearchParams({ per_page: String(perPage) })
        if (input.page) params.set('page', String(input.page))
        try {
          const response = await fetchWithoutRedirects(`${AHA_BASE}/products/${encodeURIComponent(productId)}/ideas?${params.toString()}`, {
            method: 'GET',
            headers: ahaHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: ahaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { ideas: (data as Record<string, unknown>).ideas || [], pagination: (data as Record<string, unknown>).pagination || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Aha! request failed' } }
      },
    },
    get_idea: {
      name: 'Get Idea',
      description: 'Get an Aha! idea by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ahaToken(ctx)
        if (!token) return { data: null, error: 'Aha! API token is required' }
        const ideaId = String(input.idea_id || '')
        if (!ideaId) return { data: null, error: 'idea_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${AHA_BASE}/ideas/${encodeURIComponent(ideaId)}`, {
            method: 'GET',
            headers: ahaHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: ahaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { idea: (data as Record<string, unknown>).idea || data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Aha! request failed' } }
      },
    },
    create_idea: {
      name: 'Create Idea',
      description: 'Create an idea in Aha! for a product. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ahaToken(ctx)
        if (!token) return { data: null, error: 'Aha! API token is required' }
        const productId = String(input.product_id || '')
        if (!productId) return { data: null, error: 'product_id is required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const body: Record<string, unknown> = { idea: { name } }
        if (input.description) (body.idea as Record<string, unknown>).description = String(input.description)
        if (input.visibility) (body.idea as Record<string, unknown>).visibility = String(input.visibility)
        if (input.initial_votes) (body.idea as Record<string, unknown>).initial_votes = Number(input.initial_votes)
        if (input.created_by) (body.idea as Record<string, unknown>).created_by_user = { email: String(input.created_by) }
        try {
          const response = await fetchWithoutRedirects(`${AHA_BASE}/products/${encodeURIComponent(productId)}/ideas`, {
            method: 'POST',
            headers: ahaHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: ahaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { idea: (data as Record<string, unknown>).idea || data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Aha! request failed' } }
      },
    },
    list_features: {
      name: 'List Features',
      description: 'List features for an Aha! product',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ahaToken(ctx)
        if (!token) return { data: null, error: 'Aha! API token is required' }
        const productId = String(input.product_id || '')
        if (!productId) return { data: null, error: 'product_id is required' }
        const perPage = clampPageSize(Number(input.per_page || 25), { fallback: 25, max: 200 })
        const params = new URLSearchParams({ per_page: String(perPage) })
        if (input.page) params.set('page', String(input.page))
        try {
          const response = await fetchWithoutRedirects(`${AHA_BASE}/products/${encodeURIComponent(productId)}/features?${params.toString()}`, {
            method: 'GET',
            headers: ahaHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: ahaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { features: (data as Record<string, unknown>).features || [], pagination: (data as Record<string, unknown>).pagination || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Aha! request failed' } }
      },
    },
    list_releases: {
      name: 'List Releases',
      description: 'List releases for an Aha! product',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ahaToken(ctx)
        if (!token) return { data: null, error: 'Aha! API token is required' }
        const productId = String(input.product_id || '')
        if (!productId) return { data: null, error: 'product_id is required' }
        const perPage = clampPageSize(Number(input.per_page || 25), { fallback: 25, max: 200 })
        const params = new URLSearchParams({ per_page: String(perPage) })
        if (input.page) params.set('page', String(input.page))
        try {
          const response = await fetchWithoutRedirects(`${AHA_BASE}/products/${encodeURIComponent(productId)}/releases?${params.toString()}`, {
            method: 'GET',
            headers: ahaHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: ahaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { releases: (data as Record<string, unknown>).releases || [], pagination: (data as Record<string, unknown>).pagination || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Aha! request failed' } }
      },
    },
    list_products: {
      name: 'List Products',
      description: 'List products in Aha!',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ahaToken(ctx)
        if (!token) return { data: null, error: 'Aha! API token is required' }
        const perPage = clampPageSize(Number(input.per_page || 25), { fallback: 25, max: 200 })
        const params = new URLSearchParams({ per_page: String(perPage) })
        if (input.page) params.set('page', String(input.page))
        try {
          const response = await fetchWithoutRedirects(`${AHA_BASE}/products?${params.toString()}`, {
            method: 'GET',
            headers: ahaHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: ahaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { products: (data as Record<string, unknown>).products || [], pagination: (data as Record<string, unknown>).pagination || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Aha! request failed' } }
      },
    },
    list_users: {
      name: 'List Users',
      description: 'List users for an Aha! product',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ahaToken(ctx)
        if (!token) return { data: null, error: 'Aha! API token is required' }
        const productId = String(input.product_id || '')
        if (!productId) return { data: null, error: 'product_id is required' }
        const perPage = clampPageSize(Number(input.per_page || 25), { fallback: 25, max: 200 })
        const params = new URLSearchParams({ per_page: String(perPage) })
        if (input.page) params.set('page', String(input.page))
        try {
          const response = await fetchWithoutRedirects(`${AHA_BASE}/products/${encodeURIComponent(productId)}/users?${params.toString()}`, {
            method: 'GET',
            headers: ahaHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: ahaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { users: (data as Record<string, unknown>).users || [], pagination: (data as Record<string, unknown>).pagination || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Aha! request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = ahaToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${AHA_BASE}/products?per_page=1`, {
        headers: ahaHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('aha', probeError); return false }
  },
}

export default ahaConnector
