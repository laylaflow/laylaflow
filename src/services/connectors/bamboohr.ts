import { fetchWithoutRedirects } from './http-client'
import { vendorSubdomain } from './host-safety'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * BambooHR connector — uses API key (HTTP Basic with the API key as the
 * username and "x" as the password). The subdomain comes from the
 * credential's `site` field.
 * API: https://documentation.bamboohr.com/reference
 */
function bamboohrBase(ctx: ConnectorContext): string {
  // The subdomain is spliced into the URL path, so it must be a single DNS label (no '/', '..', '?', '#').
  const subdomain = vendorSubdomain((ctx.auth as Record<string, unknown>).site || (ctx.auth as Record<string, unknown>).subdomain || '')
  return subdomain ? `https://api.bamboohr.com/api/gateway.php/${subdomain}/v1` : ''
}

const bambooHrConnector: ConnectorDefinition = {
  key: 'bamboohr',
  name: 'BambooHR',
  operations: {
    list_employees: {
      name: 'List Employees',
      description: 'List BambooHR employees in a directory',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const base = bamboohrBase(ctx)
        if (!base) return { data: null, error: 'BambooHR subdomain is required (set as "site" field)' }
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        if (!apiKey) return { data: null, error: 'BambooHR API key is required' }
        try {
          const response = await fetchWithoutRedirects(`${base}/employees/directory`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${apiKey}:x`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `BambooHR API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { employees: (data as Record<string, unknown>).employees || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'BambooHR request failed' } }
      },
    },
    get_employee: {
      name: 'Get Employee',
      description: 'Get a BambooHR employee by ID with optional fields',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const base = bamboohrBase(ctx)
        if (!base) return { data: null, error: 'BambooHR subdomain is required' }
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        if (!apiKey) return { data: null, error: 'BambooHR API key is required' }
        const employeeId = String(input.employee_id || '')
        if (!employeeId) return { data: null, error: 'employee_id is required' }
        const fields = String(input.fields || 'displayName,jobTitle,workEmail,workPhone')
        try {
          const response = await fetchWithoutRedirects(`${base}/employees/${encodeURIComponent(employeeId)}?fields=${encodeURIComponent(fields)}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${apiKey}:x`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `BambooHR API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { employee: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'BambooHR request failed' } }
      },
    },
    update_employee: {
      name: 'Update Employee',
      description: 'Update BambooHR employee fields. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const base = bamboohrBase(ctx)
        if (!base) return { data: null, error: 'BambooHR subdomain is required' }
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        if (!apiKey) return { data: null, error: 'BambooHR API key is required' }
        const employeeId = String(input.employee_id || '')
        if (!employeeId) return { data: null, error: 'employee_id is required' }
        const fields = input.fields
        if (!fields || typeof fields !== 'object') return { data: null, error: 'fields (object) is required' }
        try {
          const response = await fetchWithoutRedirects(`${base}/employees/${encodeURIComponent(employeeId)}`, {
            method: 'POST',
            headers: { Authorization: 'Basic ' + Buffer.from(`${apiKey}:x`).toString('base64'), 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(fields),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          if (!response.ok) return { data: null, error: `BambooHR API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { employee_id: employeeId, updated: true } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'BambooHR request failed' } }
      },
    },
    list_time_off_requests: {
      name: 'List Time-Off Requests',
      description: 'List BambooHR time-off requests',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const base = bamboohrBase(ctx)
        if (!base) return { data: null, error: 'BambooHR subdomain is required' }
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        if (!apiKey) return { data: null, error: 'BambooHR API key is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`${base}/time_off/requests?limit=${limit}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${apiKey}:x`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `BambooHR API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { requests: (data as Record<string, unknown>).requests || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'BambooHR request failed' } }
      },
    },
    list_departments: {
      name: 'List Departments',
      description: 'List BambooHR company departments',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const base = bamboohrBase(ctx)
        if (!base) return { data: null, error: 'BambooHR subdomain is required' }
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        if (!apiKey) return { data: null, error: 'BambooHR API key is required' }
        try {
          const response = await fetchWithoutRedirects(`${base}/meta/lists`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${apiKey}:x`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `BambooHR API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { lists: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'BambooHR request failed' } }
      },
    },
    list_reports: {
      name: 'List Reports',
      description: 'List BambooHR custom reports for the user',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const base = bamboohrBase(ctx)
        if (!base) return { data: null, error: 'BambooHR subdomain is required' }
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        if (!apiKey) return { data: null, error: 'BambooHR API key is required' }
        try {
          const response = await fetchWithoutRedirects(`${base}/reports/custom`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${apiKey}:x`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `BambooHR API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { reports: (data as Record<string, unknown>).reports || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'BambooHR request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const base = bamboohrBase(ctx)
    if (!base) return false
    const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
    if (!apiKey) return false
    try {
      const response = await fetchWithoutRedirects(`${base}/employees/directory`, {
        headers: { Authorization: 'Basic ' + Buffer.from(`${apiKey}:x`).toString('base64'), Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('bamboohr', probeError); return false }
  },
}

export default bambooHrConnector
