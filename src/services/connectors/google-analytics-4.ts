import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Google Analytics 4 (GA4) connector — uses OAuth2 access token (Bearer).
 * API: https://developers.google.com/analytics/devguides/reporting/data/v1
 */
const GA4_BASE = 'https://analyticsdata.googleapis.com/v1beta'

const ga4Connector: ConnectorDefinition = {
  key: 'google_analytics_4',
  name: 'Google Analytics 4',
  operations: {
    run_report: {
      name: 'Run Report',
      description: 'Run a GA4 report (returns rows + dimensions + metrics)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Google OAuth access token is required' }
        const propertyId = String(input.property_id || '')
        if (!propertyId) return { data: null, error: 'property_id is required (the GA4 numeric property id)' }
        const dimensions = input.dimensions
        if (!Array.isArray(dimensions) || dimensions.length === 0) return { data: null, error: 'dimensions array is required (e.g. [{name: "date"}])' }
        const metrics = input.metrics
        if (!Array.isArray(metrics) || metrics.length === 0) return { data: null, error: 'metrics array is required (e.g. [{name: "sessions"}])' }
        const body: Record<string, unknown> = { dimensions, metrics }
        if (input.date_range) {
          body.dateRanges = [input.date_range]
        } else {
          body.dateRanges = [{ startDate: String(input.start_date || '7daysAgo'), endDate: String(input.end_date || 'today') }]
        }
        if (input.limit) body.limit = Math.min(Math.max(Math.trunc(Number(input.limit)), 1), 10000)
        if (input.offset) body.offset = Math.min(Math.max(Math.trunc(Number(input.offset)), 0), 1000000)
        if (input.order_bspecs) body.orderSpecs = input.order_bspecs
        try {
          const response = await fetchWithoutRedirects(`${GA4_BASE}/properties/${encodeURIComponent(propertyId)}:runReport`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            const errMsg = errObj && typeof errObj.message === 'string' ? errObj.message : `GA4 API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { rows: (data as Record<string, unknown>).rows || [], totals: (data as Record<string, unknown>).totals || [], rowCount: (data as Record<string, unknown>).rowCount || 0 } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GA4 request failed' } }
      },
    },
    list_properties: {
      name: 'List Properties',
      description: 'List GA4 properties accessible to the credential',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Google OAuth access token is required' }
        try {
          const response = await fetchWithoutRedirects(`${GA4_BASE}/properties?pageSize=100`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            const errMsg = errObj && typeof errObj.message === 'string' ? errObj.message : `GA4 API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { properties: (data as Record<string, unknown>).properties || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GA4 request failed' } }
      },
    },
    get_property: {
      name: 'Get Property',
      description: 'Get metadata for a GA4 property by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Google OAuth access token is required' }
        const propertyId = String(input.property_id || '')
        if (!propertyId) return { data: null, error: 'property_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${GA4_BASE}/properties/${encodeURIComponent(propertyId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            const errMsg = errObj && typeof errObj.message === 'string' ? errObj.message : `GA4 API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { property: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GA4 request failed' } }
      },
    },
    get_metadata: {
      name: 'Get Metadata',
      description: 'Get the dimensions and metrics available for a GA4 property',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Google OAuth access token is required' }
        const propertyId = String(input.property_id || '')
        if (!propertyId) return { data: null, error: 'property_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${GA4_BASE}/properties/${encodeURIComponent(propertyId)}/metadata`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            const errMsg = errObj && typeof errObj.message === 'string' ? errObj.message : `GA4 API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { dimensions: (data as Record<string, unknown>).dimensions || [], metrics: (data as Record<string, unknown>).metrics || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GA4 request failed' } }
      },
    },
    run_realtime_report: {
      name: 'Run Real-Time Report',
      description: 'Run a GA4 real-time report',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Google OAuth access token is required' }
        const propertyId = String(input.property_id || '')
        if (!propertyId) return { data: null, error: 'property_id is required' }
        const dimensions = input.dimensions
        if (!Array.isArray(dimensions) || dimensions.length === 0) return { data: null, error: 'dimensions array is required' }
        const metrics = input.metrics
        if (!Array.isArray(metrics) || metrics.length === 0) return { data: null, error: 'metrics array is required' }
        const body: Record<string, unknown> = { dimensions, metrics, limit: clampPageSize(Number(input.limit || 100), { fallback: 100, max: 10000 }) }
        try {
          const response = await fetchWithoutRedirects(`${GA4_BASE}/properties/${encodeURIComponent(propertyId)}:runRealtimeReport`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            const errMsg = errObj && typeof errObj.message === 'string' ? errObj.message : `GA4 API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { rows: (data as Record<string, unknown>).rows || [], totals: (data as Record<string, unknown>).totals || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GA4 request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${GA4_BASE}/properties?pageSize=1`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('google_analytics_4', probeError); return false }
  },
}

export default ga4Connector
