import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Gusto connector — uses OAuth2 (Bearer) on the Gusto API.
 * API: https://docs.gusto.com/
 */
const GUSTO_BASE = 'https://api.gusto.com'
const GUSTO_DEMO = 'https://api.gusto-demo.com'

function gustoBase(ctx: ConnectorContext): string {
  const demo = Boolean((ctx.auth as Record<string, unknown>).demo || (ctx.auth as Record<string, unknown>).sandbox)
  return demo ? GUSTO_DEMO : GUSTO_BASE
}

const gustoConnector: ConnectorDefinition = {
  key: 'gusto',
  name: 'Gusto',
  operations: {
    list_employees: {
      name: 'List Employees',
      description: 'List Gusto employees for a company',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Gusto OAuth access token is required' }
        const companyId = String(input.company_id || '')
        if (!companyId) return { data: null, error: 'company_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${gustoBase(ctx)}/v1/companies/${encodeURIComponent(companyId)}/employees`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Gusto API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { employees: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Gusto request failed' } }
      },
    },
    get_employee: {
      name: 'Get Employee',
      description: 'Get a Gusto employee by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Gusto OAuth access token is required' }
        const employeeId = String(input.employee_id || '')
        if (!employeeId) return { data: null, error: 'employee_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${gustoBase(ctx)}/v1/employees/${encodeURIComponent(employeeId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Gusto API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { employee: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Gusto request failed' } }
      },
    },
    list_companies: {
      name: 'List Companies',
      description: 'List Gusto companies for the current user',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Gusto OAuth access token is required' }
        try {
          const response = await fetchWithoutRedirects(`${gustoBase(ctx)}/v1/me`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Gusto API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { me: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Gusto request failed' } }
      },
    },
    create_employee: {
      name: 'Create Employee',
      description: 'Create a Gusto employee. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Gusto OAuth access token is required' }
        const companyId = String(input.company_id || '')
        if (!companyId) return { data: null, error: 'company_id is required' }
        const firstName = String(input.first_name || '')
        if (!firstName) return { data: null, error: 'first_name is required' }
        const lastName = String(input.last_name || '')
        if (!lastName) return { data: null, error: 'last_name is required' }
        const body: Record<string, unknown> = { first_name: firstName, last_name: lastName }
        if (input.email) body.email = String(input.email)
        if (input.phone) body.phone = String(input.phone)
        if (input.job_title) body.job_title = String(input.job_title)
        try {
          const response = await fetchWithoutRedirects(`${gustoBase(ctx)}/v1/companies/${encodeURIComponent(companyId)}/employees`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Gusto API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { employee: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Gusto request failed' } }
      },
    },
    update_employee: {
      name: 'Update Employee',
      description: 'Update a Gusto employee. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Gusto OAuth access token is required' }
        const employeeId = String(input.employee_id || '')
        if (!employeeId) return { data: null, error: 'employee_id is required' }
        const body: Record<string, unknown> = {}
        if (input.first_name) body.first_name = String(input.first_name)
        if (input.last_name) body.last_name = String(input.last_name)
        if (input.email) body.email = String(input.email)
        if (input.phone) body.phone = String(input.phone)
        if (input.job_title) body.job_title = String(input.job_title)
        try {
          const response = await fetchWithoutRedirects(`${gustoBase(ctx)}/v1/employees/${encodeURIComponent(employeeId)}`, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Gusto API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { employee: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Gusto request failed' } }
      },
    },
    list_payrolls: {
      name: 'List Payrolls',
      description: 'List Gusto payrolls for a company',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Gusto OAuth access token is required' }
        const companyId = String(input.company_id || '')
        if (!companyId) return { data: null, error: 'company_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${gustoBase(ctx)}/v1/companies/${encodeURIComponent(companyId)}/payrolls`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Gusto API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { payrolls: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Gusto request failed' } }
      },
    },
    list_contractors: {
      name: 'List Contractors',
      description: 'List Gusto contractors for a company',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Gusto OAuth access token is required' }
        const companyId = String(input.company_id || '')
        if (!companyId) return { data: null, error: 'company_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${gustoBase(ctx)}/v1/companies/${encodeURIComponent(companyId)}/contractors`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Gusto API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { contractors: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Gusto request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${gustoBase(ctx)}/v1/me`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('gusto', probeError); return false }
  },
}

export default gustoConnector
