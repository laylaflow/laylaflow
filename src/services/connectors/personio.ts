import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Personio HR connector — uses Client ID + Client Secret to obtain an OAuth
 * access token (HTTP Basic with client_id:client_secret), then sends the
 * token as a Bearer. API: https://developer.personio.de/
 *
 * The Personio token endpoint is https://api.personio.de/v1/auth. Tokens
 * are short-lived (one day), so each call exchanges credentials for a fresh
 * token — credentials never persist past a single operation.
 */
const PERSONIO_BASE = 'https://api.personio.de'

function personioClientCreds(ctx: ConnectorContext): { clientId: string; clientSecret: string } {
  const clientId = String((ctx.auth as Record<string, unknown>).clientId || (ctx.auth as Record<string, unknown>).client_id || ctx.auth.username || '')
  const clientSecret = String((ctx.auth as Record<string, unknown>).clientSecret || (ctx.auth as Record<string, unknown>).client_secret || ctx.auth.password || '')
  return { clientId, clientSecret }
}

async function personioToken(ctx: ConnectorContext): Promise<string | ConnectorResponse> {
  const { clientId, clientSecret } = personioClientCreds(ctx)
  if (!clientId || !clientSecret) return { data: null, error: 'Personio client ID and client secret are required' }
  try {
    const response = await fetchWithoutRedirects(`${PERSONIO_BASE}/v1/auth`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: 'grant_type=client_credentials',
      signal: ctx.signal ?? AbortSignal.timeout(15000),
    })
    const data = await readBoundedJson(response)
    if (!response.ok) {
      const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Personio auth error ${response.status}`
      return { data: null, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
    }
    // Personio's /v1/auth response is `{ data: { token } }` for v1 OR a
    // standard OAuth2 `{ access_token }` envelope. Accept either.
    const payload = data as Record<string, unknown>
    const nested = typeof payload.data === 'object' && payload.data !== null ? (payload.data as Record<string, unknown>) : null
    const token = (typeof payload.access_token === 'string' ? payload.access_token : null) ?? (nested && typeof nested.token === 'string' ? nested.token : null)
    return typeof token === 'string' ? token : { data: null, error: 'Personio did not return an access token' }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'Personio OAuth request failed' }
  }
}

function personioHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

const personioConnector: ConnectorDefinition = {
  key: 'personio',
  name: 'Personio',
  operations: {
    list_employees: {
      name: 'List Employees',
      description: 'List employees in the Personio company',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await personioToken(ctx)
        if (typeof token !== 'string') return token
        const limit = clampPageSize(Number(input.limit || 100), { fallback: 100, max: 200 })
        const params = new URLSearchParams({ per_page: String(limit) })
        if (input.page) params.set('page', String(input.page))
        if (input.email) params.set('email', String(input.email))
        if (input.updated_since) params.set('updated_since', String(input.updated_since))
        try {
          const response = await fetchWithoutRedirects(`${PERSONIO_BASE}/v1/company/employees?${params.toString()}`, {
            method: 'GET',
            headers: personioHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Personio API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { employees: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Personio request failed' } }
      },
    },
    get_employee: {
      name: 'Get Employee',
      description: 'Get a single Personio employee by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await personioToken(ctx)
        if (typeof token !== 'string') return token
        const employeeId = String(input.employee_id || '')
        if (!employeeId) return { data: null, error: 'employee_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${PERSONIO_BASE}/v1/company/employees/${encodeURIComponent(employeeId)}`, {
            method: 'GET',
            headers: personioHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Personio API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { employee: (data as Record<string, unknown>).data || data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Personio request failed' } }
      },
    },
    list_attendances: {
      name: 'List Attendances',
      description: 'List Personio attendance records',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await personioToken(ctx)
        if (typeof token !== 'string') return token
        const limit = clampPageSize(Number(input.limit || 100), { fallback: 100, max: 200 })
        const params = new URLSearchParams({ per_page: String(limit) })
        if (input.page) params.set('page', String(input.page))
        if (input.employee_id) params.set('employee_id', String(input.employee_id))
        if (input.start_date) params.set('start_date', String(input.start_date))
        if (input.end_date) params.set('end_date', String(input.end_date))
        try {
          const response = await fetchWithoutRedirects(`${PERSONIO_BASE}/v1/attendances?${params.toString()}`, {
            method: 'GET',
            headers: personioHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Personio API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { attendances: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Personio request failed' } }
      },
    },
    create_attendance: {
      name: 'Create Attendance',
      description: 'Create a Personio attendance record. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await personioToken(ctx)
        if (typeof token !== 'string') return token
        const employeeId = String(input.employee_id || '')
        if (!employeeId) return { data: null, error: 'employee_id is required' }
        const attendanceDate = String(input.date || '')
        if (!attendanceDate) return { data: null, error: 'date is required (YYYY-MM-DD)' }
        const startTime = String(input.start_time || '')
        if (!startTime) return { data: null, error: 'start_time is required (HH:MM)' }
        const endTime = String(input.end_time || '')
        if (!endTime) return { data: null, error: 'end_time is required (HH:MM)' }
        const body: Record<string, unknown> = {
          employee_id: Number(employeeId),
          date: attendanceDate,
          start_time: startTime,
          end_time: endTime,
        }
        if (input.attendance_type_id) body.attendance_type_id = Number(input.attendance_type_id)
        if (input.break) body.break = Number(input.break)
        if (input.comment) body.comment = String(input.comment)
        if (input.is_holiday) body.is_holiday = Boolean(input.is_holiday)
        if (input.is_on_demand_absence) body.is_on_demand_absence = Boolean(input.is_on_demand_absence)
        try {
          const response = await fetchWithoutRedirects(`${PERSONIO_BASE}/v1/attendances`, {
            method: 'POST',
            headers: personioHeaders(token, true),
            body: JSON.stringify({ attendance: body }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Personio API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { attendance: (data as Record<string, unknown>).data || data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Personio request failed' } }
      },
    },
    list_projects: {
      name: 'List Projects',
      description: 'List Personio company projects',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = await personioToken(ctx)
        if (typeof token !== 'string') return token
        try {
          const response = await fetchWithoutRedirects(`${PERSONIO_BASE}/v1/company/projects`, {
            method: 'GET',
            headers: personioHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Personio API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { projects: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Personio request failed' } }
      },
    },
    list_departments: {
      name: 'List Departments',
      description: 'List Personio company departments',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = await personioToken(ctx)
        if (typeof token !== 'string') return token
        try {
          const response = await fetchWithoutRedirects(`${PERSONIO_BASE}/v1/company/departments`, {
            method: 'GET',
            headers: personioHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Personio API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { departments: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Personio request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = await personioToken(ctx)
    if (typeof token !== 'string') return false
    try {
      const response = await fetchWithoutRedirects(`${PERSONIO_BASE}/v1/company/employees?per_page=1`, {
        headers: personioHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('personio', probeError); return false }
  },
}

export default personioConnector
