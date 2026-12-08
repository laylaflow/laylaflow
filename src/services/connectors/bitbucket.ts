import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Bitbucket connector — uses an app password or OAuth token. API: https://developer.atlassian.com/bitbucket/api/2/reference/
 */
const BASE = 'https://api.bitbucket.org/2.0'

function bitbucket_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function bitbucket_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function bitbucket_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Bitbucket API error ${status}`
}

const bitbucketConnector: ConnectorDefinition = {
  key: 'bitbucket',
  name: 'Bitbucket',
  operations: {
    list_repositories: {
      name: 'List Repositories',
      description: 'List repositories for the authenticated user',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = bitbucket_token(ctx)
        if (!token) return { data: null, error: 'Bitbucket API key is required' }
        const url = `${BASE}/repositories`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: bitbucket_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: bitbucket_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Bitbucket request failed' }
        }
      },
    },
    get_repository: {
      name: 'Get Repository',
      description: 'Get details of a specific repository',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = bitbucket_token(ctx)
        if (!token) return { data: null, error: 'Bitbucket API key is required' }
        const url = `${BASE}/repositories/${String(input.workspace)}/${String(input.repo_slug)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: bitbucket_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: bitbucket_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Bitbucket request failed' }
        }
      },
    },
    list_commits: {
      name: 'List Commits',
      description: 'List commits for a repository',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = bitbucket_token(ctx)
        if (!token) return { data: null, error: 'Bitbucket API key is required' }
        const url = `${BASE}/repositories/${String(input.workspace)}/${String(input.repo_slug)}/commits`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: bitbucket_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: bitbucket_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Bitbucket request failed' }
        }
      },
    },
    create_issue: {
      name: 'Create Issue',
      description: 'Create a new issue. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = bitbucket_token(ctx)
        if (!token) return { data: null, error: 'Bitbucket API key is required' }
        const url = `${BASE}/repositories/${String(input.workspace)}/${String(input.repo_slug)}/issues`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: bitbucket_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: bitbucket_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Bitbucket request failed' }
        }
      },
    },
  },

  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = bitbucket_token(ctx)
    if (!token) { recordProbeFailure('bitbucket', 'Bitbucket token is required'); return false }
    try {
      const response = await fetchWithoutRedirects(`${BASE}/user`, {
        method: 'GET',
        headers: bitbucket_headers(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      if (!response.ok) { recordProbeFailure('bitbucket', `Bitbucket rejected the credentials (HTTP ${response.status})`); return false }
      return true
    } catch (probeError) { recordProbeFailure('bitbucket', probeError); return false }
  },
}

export default bitbucketConnector
