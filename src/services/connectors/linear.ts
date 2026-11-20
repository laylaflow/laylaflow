import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/** Pull the first Linear GraphQL error message out of the {errors:[{message}]} shape, falling back to {message}. */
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

/**
 * Linear workflow connector — lets a FlowPilot workflow create and read
 * Linear issues (used in #67 — bug report to issue tracker, and #82 — contract
 * & probation period expiry reminder).
 *
 * Auth: a Linear Personal API Key (Bearer). The customer generates it in
 * Linear's settings (API section) and stores it as the connector credential
 * (api_key auth type). API: https://developers.linear.app/docs/graphql/
 *
 * Linear uses a single GraphQL endpoint; each operation is a GraphQL query or
 * mutation. Operations cover the 150-template library's needs: get_issue,
 * create_issue, list_issues, add_comment, list_teams.
 */
const linearConnector: ConnectorDefinition = {
  key: 'linear',
  name: 'Linear',
  operations: {
    get_issue: {
      name: 'Get Issue',
      description: 'Get a single Linear issue by id or identifier (e.g. ENG-123)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Linear personal API key is required' }
        const issueId = String(input.issue_id || input.identifier || '')
        if (!issueId) return { data: null, error: 'issue_id or identifier is required' }

        // Linear accepts either the UUID id or the human identifier (e.g. ENG-123).
        // For the identifier we need to look up via the issueByIdentifier query.
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(issueId)
        const query = isUuid
          ? `query { issue(id: "${issueId}") { id identifier title description state { name } assignee { name email } team { key name } priority labels { nodes { name } } createdAt updatedAt } }`
          : `query { issueByIdentifier(identifier: "${issueId}") { id identifier title description state { name } assignee { name email } team { key name } priority labels { nodes { name } } createdAt updatedAt } }`

        try {
          const response = await fetchWithoutRedirects('https://api.linear.app/graphql', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ query }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = linearErrorMessage(data)
            return { data: null, error: msg || `Linear API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          // GraphQL returns errors with HTTP 200; check after the status check.
          const graphqlError = linearErrorMessage(data)
          if (graphqlError) return { data: null, error: graphqlError }
          const issue = (data as Record<string, unknown>).data
          const issueData = (issue as Record<string, unknown>).issue || (issue as Record<string, unknown>).issueByIdentifier
          return { data: issueData }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Linear request failed' }
        }
      },
    },
    create_issue: {
      name: 'Create Issue',
      description: 'Create a Linear issue. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Linear personal API key is required' }
        const teamId = String(input.team_id || '')
        if (!teamId) return { data: null, error: 'team_id is required (use list_teams to find it)' }
        const title = String(input.title || '')
        if (!title) return { data: null, error: 'title is required' }

        const variables: Record<string, unknown> = { teamId, title: String(title) }
        if (input.description) variables.description = String(input.description)
        if (input.assignee_id) variables.assigneeId = String(input.assignee_id)
        if (input.priority !== undefined) variables.priority = Number(input.priority)
        if (input.label_ids && Array.isArray(input.label_ids)) variables.labelIds = input.label_ids

        const mutation = `mutation CreateIssue($teamId: String!, $title: String!, $description: String, $assigneeId: String, $priority: Int, $labelIds: [String!]) { issueCreate(input: { teamId: $teamId, title: $title, description: $description, assigneeId: $assigneeId, priority: $priority, labelIds: $labelIds }) { success issue { id identifier title state { name } assignee { name } team { key name } createdAt } } }`

        try {
          const response = await fetchWithoutRedirects('https://api.linear.app/graphql', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ query: mutation, variables }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = linearErrorMessage(data)
            return { data: null, error: msg || `Linear API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const graphqlError = linearErrorMessage(data)
          if (graphqlError) return { data: null, error: graphqlError }
          const createResult = (data as Record<string, unknown>).data as Record<string, unknown>
          const issueCreate = createResult.issueCreate as Record<string, unknown>
          if (!issueCreate?.success) return { data: null, error: 'Linear issueCreate did not succeed' }
          return { data: issueCreate.issue }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Linear request failed' }
        }
      },
    },
    list_issues: {
      name: 'List Issues',
      description: 'List recent Linear issues for a team (max 50 per page; Linear caps first-page at 50)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Linear personal API key is required' }
        const teamId = String(input.team_id || '')
        if (!teamId) return { data: null, error: 'team_id is required' }
        const first = clampPageSize(input.first, { fallback: 50, max: 50 })
        const filter = input.filter ? String(input.filter) : `{ team: { id: { eq: "${teamId}" } } }`

        const query = `query { issues(filter: ${filter}, first: ${first}) { nodes { id identifier title state { name } assignee { name } priority createdAt updatedAt } } }`

        try {
          const response = await fetchWithoutRedirects('https://api.linear.app/graphql', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ query }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = linearErrorMessage(data)
            return { data: null, error: msg || `Linear API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const graphqlError = linearErrorMessage(data)
          if (graphqlError) return { data: null, error: graphqlError }
          const issuesData = (data as Record<string, unknown>).data as Record<string, unknown>
          return { data: { issues: (issuesData.issues as Record<string, unknown>).nodes || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Linear request failed' }
        }
      },
    },
    add_comment: {
      name: 'Add Comment',
      description: 'Add a comment to a Linear issue. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Linear personal API key is required' }
        const issueId = String(input.issue_id || '')
        if (!issueId) return { data: null, error: 'issue_id is required (the Linear UUID)' }
        const body = String(input.body || '')
        if (!body) return { data: null, error: 'body is required' }

        const mutation = `mutation CreateComment($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success comment { id body createdAt user { name } } } }`

        try {
          const response = await fetchWithoutRedirects('https://api.linear.app/graphql', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ query: mutation, variables: { issueId, body: String(body) } }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = linearErrorMessage(data)
            return { data: null, error: msg || `Linear API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const graphqlError = linearErrorMessage(data)
          if (graphqlError) return { data: null, error: graphqlError }
          const createResult = (data as Record<string, unknown>).data as Record<string, unknown>
          return { data: createResult.commentCreate }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Linear request failed' }
        }
      },
    },
    list_teams: {
      name: 'List Teams',
      description: 'List the Linear teams the user belongs to (used to find the team_id for create_issue)',
      async execute(ctx: ConnectorContext, _input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Linear personal API key is required' }

        const query = `query { teams { nodes { id key name } } }`

        try {
          const response = await fetchWithoutRedirects('https://api.linear.app/graphql', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ query }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = linearErrorMessage(data)
            return { data: null, error: msg || `Linear API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const graphqlError = linearErrorMessage(data)
          if (graphqlError) return { data: null, error: graphqlError }
          const teamsData = (data as Record<string, unknown>).data as Record<string, unknown>
          return { data: { teams: (teamsData.teams as Record<string, unknown>).nodes || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Linear request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const query = `query { viewer { id email name } }`
      const response = await fetchWithoutRedirects('https://api.linear.app/graphql', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query }),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('linear', probeError)
      return false
    }
  },
}

export default linearConnector
