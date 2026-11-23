import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Klaviyo connector — uses Private API Key (Bearer).
 * API: https://developers.klaviyo.com/en/reference/api-overview
 */
const klaviyoConnector: ConnectorDefinition = {
  key: 'klaviyo',
  name: 'Klaviyo',
  operations: {
    list_profiles: {
      name: 'List Profiles',
      description: 'List profiles (contacts) in Klaviyo',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Klaviyo private API key is required' }
        const count = clampPageSize(input.count, { fallback: 10, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`https://a.klaviyo.com/api/profiles/?page[size]=${count}`, {
            method: 'GET',
            headers: { Authorization: `Klaviyo-API-Key ${token}`, Accept: 'application/json', revision: '2024-10-15' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.errors; const errDetail = Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object' ? (errors[0] as Record<string, unknown>).detail as string : ''; if (!response.ok) return { data, error: errDetail || `Klaviyo API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { profiles: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Klaviyo request failed' } }
      },
    },
    create_profile: {
      name: 'Create Profile',
      description: 'Add a new profile (contact) to Klaviyo. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Klaviyo private API key is required' }
        const email = String(input.email || '')
        if (!email) return { data: null, error: 'email is required' }
        const body: Record<string, unknown> = {
          data: {
            type: 'profile',
            attributes: { email, ...input.first_name ? { first_name: String(input.first_name) } : {}, ...input.last_name ? { last_name: String(input.last_name) } : {}, ...input.phone_number ? { phone_number: String(input.phone_number) } : {} },
          },
        }
        if (input.list_id) {
          (body.data as Record<string, unknown>).relationships = { lists: { data: [{ type: 'list', id: String(input.list_id) }] } }
        }
        try {
          const response = await fetchWithoutRedirects('https://a.klaviyo.com/api/profiles/', {
            method: 'POST',
            headers: { Authorization: `Klaviyo-API-Key ${token}`, 'Content-Type': 'application/json', Accept: 'application/json', revision: '2024-10-15' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.errors; const errDetail = Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object' ? (errors[0] as Record<string, unknown>).detail as string : ''; if (!response.ok) return { data, error: errDetail || `Klaviyo API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Klaviyo request failed' } }
      },
    },
    list_lists: {
      name: 'List Lists',
      description: 'List Klaviyo lists (segments)',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Klaviyo private API key is required' }
        try {
          const response = await fetchWithoutRedirects('https://a.klaviyo.com/api/lists/?page[size]=20', {
            method: 'GET',
            headers: { Authorization: `Klaviyo-API-Key ${token}`, Accept: 'application/json', revision: '2024-10-15' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.errors; const errDetail = Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object' ? (errors[0] as Record<string, unknown>).detail as string : ''; if (!response.ok) return { data, error: errDetail || `Klaviyo API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { lists: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Klaviyo request failed' } }
      },
    },
    send_event: {
      name: 'Send Event (Track)',
      description: 'Track a custom event for a profile. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Klaviyo private API key is required' }
        const eventName = String(input.event_name || '')
        if (!eventName) return { data: null, error: 'event_name is required' }
        const email = String(input.email || '')
        if (!email) return { data: null, error: 'email is required' }
        const body: Record<string, unknown> = {
          data: {
            type: 'event',
            attributes: {
              name: eventName,
              profile: { data: { type: 'profile', attributes: { email } } },
              ...input.properties && typeof input.properties === 'object' ? { properties: input.properties } : {},
              ...input.value ? { value: Number(input.value) } : {},
            },
          },
        }
        try {
          const response = await fetchWithoutRedirects('https://a.klaviyo.com/api/events/', {
            method: 'POST',
            headers: { Authorization: `Klaviyo-API-Key ${token}`, 'Content-Type': 'application/json', Accept: 'application/json', revision: '2024-10-15' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.errors; const errDetail = Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object' ? (errors[0] as Record<string, unknown>).detail as string : ''; if (!response.ok) return { data, error: errDetail || `Klaviyo API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Klaviyo request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://a.klaviyo.com/api/profiles/?page[size]=1', {
        headers: { Authorization: `Klaviyo-API-Key ${token}`, Accept: 'application/json', revision: '2024-10-15' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('klaviyo', probeError); return false }
  },
}

export default klaviyoConnector
