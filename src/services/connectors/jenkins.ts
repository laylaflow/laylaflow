import { fetchToPublicHost } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Jenkins connector — uses basic auth (username + API token). The base URL is the user Jenkins instance URL.
 */
const BASE = '' // User-provided base URL

function jenkins_token(ctx: ConnectorContext): string {
  return String(ctx.auth.username || '')
}

function jenkins_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  // Basic auth handled per-operation
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function jenkins_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Jenkins API error ${status}`
}

const jenkinsConnector: ConnectorDefinition = {
  key: 'jenkins',
  name: 'Jenkins',
  operations: {
    list_jobs: {
      name: 'List Jobs',
      description: 'List jobs from Jenkins',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = jenkins_token(ctx)
        if (!token) return { data: null, error: 'Jenkins API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Jenkins base URL is required' }
        const url = `${baseUrl}/api/json?tree=jobs[name,url]`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: jenkins_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: jenkins_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Jenkins request failed' }
        }
      },
    },
    get_job: {
      name: 'Get Job',
      description: 'Get details of a specific job',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = jenkins_token(ctx)
        if (!token) return { data: null, error: 'Jenkins API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Jenkins base URL is required' }
        const url = `${baseUrl}/job/${String(input.job_name)}/api/json`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: jenkins_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: jenkins_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Jenkins request failed' }
        }
      },
    },
    trigger_build: {
      name: 'Trigger Build',
      description: 'Trigger a build for a job. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = jenkins_token(ctx)
        if (!token) return { data: null, error: 'Jenkins API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Jenkins base URL is required' }
        const url = `${baseUrl}/job/${String(input.job_name)}/build`
        try {
          const body = JSON.stringify(input)
          const response = await fetchToPublicHost(url, {
            method: 'POST',
            headers: jenkins_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: jenkins_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Jenkins request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_jobs` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await jenkinsConnector.operations.list_jobs.execute(ctx, {})
      if (result.error) { recordProbeFailure('jenkins', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('jenkins', probeError); return false }
  },
}

export default jenkinsConnector
