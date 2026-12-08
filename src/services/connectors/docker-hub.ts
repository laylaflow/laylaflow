import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { recordProbeFailure } from './probe-diagnostics'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Docker Hub connector — uses a personal access token. API: https://docs.docker.com/docker-hub/api/latest/
 */
const BASE = 'https://hub.docker.com/v2'

function docker_hub_secret(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

/**
 * Docker Hub's API takes a short-lived bearer token, not the personal access token itself. With a username
 * saved, the access token is exchanged (POST /v2/auth/token, identifier + secret). Without one the saved value
 * is used as-is, which keeps working for someone who pasted a ready-made bearer token.
 * Returns the token, or an error message when Docker Hub rejects the exchange.
 */
async function docker_hub_bearer(ctx: ConnectorContext): Promise<{ token: string; error?: undefined } | { token?: undefined; error: string; status?: number }> {
  const secret = docker_hub_secret(ctx)
  if (!secret) return { error: 'Docker Hub API key is required' }
  const identifier = String(ctx.auth.username || ctx.auth.identifier || '').trim()
  if (!identifier) return { token: secret }
  try {
    const response = await fetchWithoutRedirects(`${BASE.replace('/v2', '')}/v2/auth/token`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, secret }),
      signal: ctx.signal ?? AbortSignal.timeout(15000),
    })
    const data = await readBoundedJson<Record<string, unknown>>(response)
    const accessToken = typeof data?.access_token === 'string' ? data.access_token : ''
    if (!response.ok || !accessToken) return { error: `Docker Hub rejected the username or access token (HTTP ${response.status})`, status: response.status }
    return { token: accessToken }
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Docker Hub sign-in failed' }
  }
}

function docker_hub_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function docker_hub_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Docker Hub API error ${status}`
}

const docker_hubConnector: ConnectorDefinition = {
  key: 'docker_hub',
  name: 'Docker Hub',
  operations: {
    list_repositories: {
      name: 'List Repositories',
      description: 'List repositories for the authenticated user',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const bearer = await docker_hub_bearer(ctx)
        if (bearer.error !== undefined) return { data: null, error: bearer.error, ...(bearer.status ? providerStatusFields(bearer.status, null) : {}) }
        const token = bearer.token
        const url = `${BASE}/repositories/${String(input.namespace)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: docker_hub_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: docker_hub_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Docker Hub request failed' }
        }
      },
    },
    get_repository: {
      name: 'Get Repository',
      description: 'Get details of a specific repository',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const bearer = await docker_hub_bearer(ctx)
        if (bearer.error !== undefined) return { data: null, error: bearer.error, ...(bearer.status ? providerStatusFields(bearer.status, null) : {}) }
        const token = bearer.token
        const url = `${BASE}/repositories/${String(input.namespace)}/${String(input.repository)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: docker_hub_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: docker_hub_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Docker Hub request failed' }
        }
      },
    },
    list_tags: {
      name: 'List Tags',
      description: 'List tags for a repository',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const bearer = await docker_hub_bearer(ctx)
        if (bearer.error !== undefined) return { data: null, error: bearer.error, ...(bearer.status ? providerStatusFields(bearer.status, null) : {}) }
        const token = bearer.token
        const url = `${BASE}/repositories/${String(input.namespace)}/${String(input.repository)}/tags`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: docker_hub_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: docker_hub_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Docker Hub request failed' }
        }
      },
    },
  },

  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    // Docker Hub validates the username + access token when it issues the bearer token, so a successful
    // exchange is the check. A bare token cannot be checked without a namespace, so a username is needed.
    if (!String(ctx.auth.username || ctx.auth.identifier || '').trim()) {
      recordProbeFailure('docker_hub', 'Save your Docker Hub username with the access token so the connection can be checked')
      return false
    }
    const bearer = await docker_hub_bearer(ctx)
    if (bearer.error !== undefined) { recordProbeFailure('docker_hub', bearer.error); return false }
    return true
  },
}

export default docker_hubConnector
