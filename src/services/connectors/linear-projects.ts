import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Linear Projects connector — complements the core linear connector with a
 * focused project surface (list, get, create, update, plus project updates).
 * Auth is a Linear Personal API Key sent verbatim in the Authorization header; every operation is a GraphQL
 * query or mutation against the single https://api.linear.app/graphql endpoint.
 * API: https://developers.linear.app/docs/graphql/
 */
const LINEAR_GRAPHQL = 'https://api.linear.app/graphql'

function linearToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function linearHeaders(token: string): Record<string, string> {
  return { Authorization: token, 'Content-Type': 'application/json', Accept: 'application/json' }
}

/** Pull the first Linear GraphQL error message out of the {errors:[{message}]} shape. */
function linearPriority(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 4) return value
  const priorities: Record<string, number> = { no_priority: 0, none: 0, urgent: 1, high: 2, medium: 3, low: 4 }
  const key = String(value ?? '').trim().toLowerCase()
  return Object.prototype.hasOwnProperty.call(priorities, key) ? priorities[key] : null
}

function linearErrorMessage(data: unknown): string {
  if (!data || typeof data !== 'object') return ''
  const root = data as Record<string, unknown>
  const errors = root.errors
  if (Array.isArray(errors) && errors.length > 0) {
    const first = errors[0]
    if (first && typeof first === 'object') {
      const message = (first as Record<string, unknown>).message
      if (typeof message === 'string') return message
    }
  }
  const message = root.message
  return typeof message === 'string' ? message : ''
}

async function linearGraphQL(ctx: ConnectorContext, query: string, variables: Record<string, unknown> = {}): Promise<ConnectorResponse> {
  const token = linearToken(ctx)
  if (!token) return { data: null, error: 'Linear personal API key is required' }
  try {
    const response = await fetchWithoutRedirects(LINEAR_GRAPHQL, {
      method: 'POST',
      headers: linearHeaders(token),
      body: JSON.stringify({ query, variables }),
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const data = await readBoundedJson(response)
    if (!response.ok) {
      const msg = linearErrorMessage(data)
      return { data: null, error: msg || `Linear API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
    }
    const graphqlError = linearErrorMessage(data)
    if (graphqlError) return { data: null, error: graphqlError }
    const result = (data as Record<string, unknown>).data as Record<string, unknown>
    return { data: result || {} }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'Linear request failed' }
  }
}

const linearProjectsConnector: ConnectorDefinition = {
  key: 'linear_projects',
  name: 'Linear Projects',
  operations: {
    list_projects: {
      name: 'List Projects',
      description: 'List Linear projects (optionally filtered by team)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const first = clampPageSize(input.first ?? input.limit ?? 50, { fallback: 50, max: 50 })
        const teamId = String(input.team_id || '').trim()
        const query = teamId
          ? `query ListProjects($first: Int!, $teamId: String!) { projects(filter: { team: { id: { eq: $teamId } } }, first: $first) { nodes { id name description status { name } teams { nodes { id key name } } progress createdAt updatedAt } } }`
          : `query ListProjects($first: Int!) { projects(first: $first) { nodes { id name description status { name } teams { nodes { id key name } } progress createdAt updatedAt } } }`
        return linearGraphQL(ctx, query, teamId ? { first, teamId } : { first })
      },
    },
    get_project: {
      name: 'Get Project',
      description: 'Get a single Linear project by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const projectId = String(input.project_id || input.id || '')
        if (!projectId) return { data: null, error: 'project_id is required' }
        const query = `query GetProject($projectId: String!) { project(id: $projectId) { id name description status { name } teams { nodes { id key name } } progress startDate targetDate createdAt updatedAt } }`
        return linearGraphQL(ctx, query, { projectId })
      },
    },
    create_project: {
      name: 'Create Project',
      description: 'Create a Linear project. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const teamIds = Array.isArray(input.team_ids)
          ? input.team_ids.map(value => String(value).trim()).filter(Boolean)
          : String(input.team_id || '').trim() ? [String(input.team_id).trim()] : []
        if (teamIds.length === 0) return { data: null, error: 'team_id or team_ids is required (use the linear list_teams operation to find them)' }
        const name = String(input.name || '').trim()
        if (!name) return { data: null, error: 'name is required' }
        const variables: Record<string, unknown> = { teamIds, name }
        if (input.description) variables.description = String(input.description)
        const statusId = String(input.project_status_id || input.project_state_id || '').trim()
        if (statusId) variables.statusId = statusId
        if (input.start_date) variables.startDate = String(input.start_date)
        if (input.target_date) variables.targetDate = String(input.target_date)
        if (input.lead_id) variables.leadId = String(input.lead_id)
        if (input.priority !== undefined) { const priority = linearPriority(input.priority); if (priority === null) return { data: null, error: 'priority must be 0–4 or none, urgent, high, medium, low' }; variables.priority = priority }
        const mutation = `mutation CreateProject($teamIds: [String!]!, $name: String!, $description: String, $statusId: String, $startDate: TimelessDate, $targetDate: TimelessDate, $leadId: String, $priority: Int) { projectCreate(input: { teamIds: $teamIds, name: $name, description: $description, statusId: $statusId, startDate: $startDate, targetDate: $targetDate, leadId: $leadId, priority: $priority }) { success project { id name description status { name } teams { nodes { id key name } } progress createdAt updatedAt } } }`
        return linearGraphQL(ctx, mutation, variables)
      },
    },
    update_project: {
      name: 'Update Project',
      description: 'Update a Linear project by id. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const projectId = String(input.project_id || input.id || '')
        if (!projectId) return { data: null, error: 'project_id is required' }
        const variables: Record<string, unknown> = { projectId }
        if (input.name) variables.name = String(input.name)
        if (input.description !== undefined) variables.description = String(input.description)
        const statusId = String(input.project_status_id || input.project_state_id || '').trim()
        if (statusId) variables.statusId = statusId
        if (input.start_date) variables.startDate = String(input.start_date)
        if (input.target_date) variables.targetDate = String(input.target_date)
        if (input.lead_id) variables.leadId = String(input.lead_id)
        if (input.priority !== undefined) { const priority = linearPriority(input.priority); if (priority === null) return { data: null, error: 'priority must be 0–4 or none, urgent, high, medium, low' }; variables.priority = priority }
        if (Object.keys(variables).length <= 1) return { data: null, error: 'at least one updatable field is required (name, description, project_status_id, start_date, target_date, lead_id, priority)' }
        const mutation = `mutation UpdateProject($projectId: String!, $name: String, $description: String, $statusId: String, $startDate: TimelessDate, $targetDate: TimelessDate, $leadId: String, $priority: Int) { projectUpdate(id: $projectId, input: { name: $name, description: $description, statusId: $statusId, startDate: $startDate, targetDate: $targetDate, leadId: $leadId, priority: $priority }) { success project { id name description status { name } teams { nodes { id key name } } progress updatedAt } } }`
        return linearGraphQL(ctx, mutation, variables)
      },
    },
    list_project_updates: {
      name: 'List Project Updates',
      description: 'List updates posted to a Linear project (project journal entries)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const projectId = String(input.project_id || input.id || '')
        if (!projectId) return { data: null, error: 'project_id is required' }
        const first = clampPageSize(input.first ?? input.limit ?? 25, { fallback: 25, max: 50 })
        const query = `query ProjectUpdates($projectId: String!, $first: Int!) { project(id: $projectId) { id name projectUpdates(first: $first) { nodes { id body user { name email } createdAt updatedAt } } } }`
        return linearGraphQL(ctx, query, { projectId, first })
      },
    },
    create_project_update: {
      name: 'Create Project Update',
      description: 'Post a project update to a Linear project. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const projectId = String(input.project_id || input.id || '')
        if (!projectId) return { data: null, error: 'project_id is required' }
        const body = String(input.body || '')
        if (!body) return { data: null, error: 'body (update text) is required' }
        const variables: Record<string, unknown> = { projectId, body: String(body) }
        if (input.health) { const health = String(input.health); if (!['onTrack', 'atRisk', 'offTrack'].includes(health)) return { data: null, error: 'health must be onTrack, atRisk, or offTrack' }; variables.health = health }
        const mutation = `mutation CreateProjectUpdate($projectId: String!, $body: String!, $health: ProjectUpdateHealthType) { projectUpdateCreate(input: { projectId: $projectId, body: $body, health: $health }) { success projectUpdate { id body user { name email } createdAt updatedAt } } }`
        return linearGraphQL(ctx, mutation, variables)
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = linearToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(LINEAR_GRAPHQL, {
        method: 'POST',
        headers: linearHeaders(token),
        body: JSON.stringify({ query: 'query { viewer { id email name } }' }),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      if (!response.ok) return false
      const data = await readBoundedJson<unknown>(response)
      return Boolean(data && typeof data === 'object' && !Array.isArray(data) && !(data as Record<string, unknown>).errors)
    } catch (probeError) {
      recordProbeFailure('linear_projects', probeError)
      return false
    }
  },
}

export default linearProjectsConnector
