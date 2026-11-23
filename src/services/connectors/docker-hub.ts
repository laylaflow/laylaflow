import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Docker Hub connector — uses a personal access token. API: https://docs.docker.com/docker-hub/api/latest/
 */
const BASE = 'https://hub.docker.com/v2'

function docker_hub_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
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
        const token = docker_hub_token(ctx)
        if (!token) return { data: null, error: 'Docker Hub API key is required' }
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
        const token = docker_hub_token(ctx)
        if (!token) return { data: null, error: 'Docker Hub API key is required' }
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
        const token = docker_hub_token(ctx)
        if (!token) return { data: null, error: 'Docker Hub API key is required' }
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
}

export default docker_hubConnector
