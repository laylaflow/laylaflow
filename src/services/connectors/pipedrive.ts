import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Pipedrive connector — uses API token in query string.
 * API: https://developers.pipedrive.com/docs/api/v1
 */
const PIPEDRIVE_BASE = 'https://api.pipedrive.com/v1'

const pipedriveConnector: ConnectorDefinition = {
  key: 'pipedrive',
  name: 'Pipedrive',
  operations: {
    list_deals: {
      name: 'List Deals',
      description: 'List Pipedrive deals',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Pipedrive API token is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 500 })
        try {
          const response = await fetchWithoutRedirects(`${PIPEDRIVE_BASE}/deals?api_token=${encodeURIComponent(apiKey)}&limit=${limit}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Pipedrive API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { deals: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Pipedrive request failed' } }
      },
    },
    get_deal: {
      name: 'Get Deal',
      description: 'Get a Pipedrive deal by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Pipedrive API token is required' }
        const dealId = String(input.deal_id || '')
        if (!dealId) return { data: null, error: 'deal_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${PIPEDRIVE_BASE}/deals/${encodeURIComponent(dealId)}?api_token=${encodeURIComponent(apiKey)}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Pipedrive API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { deal: (data as Record<string, unknown>).data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Pipedrive request failed' } }
      },
    },
    create_deal: {
      name: 'Create Deal',
      description: 'Create a Pipedrive deal. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Pipedrive API token is required' }
        const title = String(input.title || '')
        if (!title) return { data: null, error: 'title is required' }
        const body: Record<string, unknown> = { title }
        if (input.value) body.value = String(input.value)
        if (input.currency) body.currency = String(input.currency)
        if (input.person_id) body.person_id = Number(input.person_id)
        if (input.org_id) body.org_id = Number(input.org_id)
        if (input.stage_id) body.stage_id = Number(input.stage_id)
        try {
          const response = await fetchWithoutRedirects(`${PIPEDRIVE_BASE}/deals?api_token=${encodeURIComponent(apiKey)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Pipedrive API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { deal: (data as Record<string, unknown>).data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Pipedrive request failed' } }
      },
    },
    update_deal: {
      name: 'Update Deal',
      description: 'Update a Pipedrive deal (e.g. stage). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Pipedrive API token is required' }
        const dealId = String(input.deal_id || '')
        if (!dealId) return { data: null, error: 'deal_id is required' }
        const body: Record<string, unknown> = {}
        if (input.title) body.title = String(input.title)
        if (input.value) body.value = String(input.value)
        if (input.stage_id) body.stage_id = Number(input.stage_id)
        if (input.status) body.status = String(input.status)
        try {
          const response = await fetchWithoutRedirects(`${PIPEDRIVE_BASE}/deals/${encodeURIComponent(dealId)}?api_token=${encodeURIComponent(apiKey)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Pipedrive API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { deal: (data as Record<string, unknown>).data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Pipedrive request failed' } }
      },
    },
    list_persons: {
      name: 'List Persons',
      description: 'List Pipedrive persons (contacts)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Pipedrive API token is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 500 })
        try {
          const response = await fetchWithoutRedirects(`${PIPEDRIVE_BASE}/persons?api_token=${encodeURIComponent(apiKey)}&limit=${limit}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Pipedrive API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { persons: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Pipedrive request failed' } }
      },
    },
    create_person: {
      name: 'Create Person',
      description: 'Create a Pipedrive person. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Pipedrive API token is required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const body: Record<string, unknown> = { name }
        if (input.email) body.email = [String(input.email)]
        if (input.phone) body.phone = [String(input.phone)]
        if (input.org_id) body.org_id = Number(input.org_id)
        try {
          const response = await fetchWithoutRedirects(`${PIPEDRIVE_BASE}/persons?api_token=${encodeURIComponent(apiKey)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Pipedrive API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { person: (data as Record<string, unknown>).data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Pipedrive request failed' } }
      },
    },
    list_activities: {
      name: 'List Activities',
      description: 'List Pipedrive activities',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Pipedrive API token is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 500 })
        try {
          const response = await fetchWithoutRedirects(`${PIPEDRIVE_BASE}/activities?api_token=${encodeURIComponent(apiKey)}&limit=${limit}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Pipedrive API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { activities: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Pipedrive request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const apiKey = String(ctx.auth.apiKey || '')
    if (!apiKey) return false
    try {
      const response = await fetchWithoutRedirects(`${PIPEDRIVE_BASE}/users/me?api_token=${encodeURIComponent(apiKey)}`, {
        headers: { Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('pipedrive', probeError); return false }
  },
}

export default pipedriveConnector
