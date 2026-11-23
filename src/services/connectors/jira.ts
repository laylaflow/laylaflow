import { fetchWithoutRedirects } from './http-client'
import { vendorHost } from './host-safety'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/** Pull the first Jira error message out of the {errorMessages:[]} shape, falling back to {message}. */
function jiraErrorMessage(data: unknown): string {
  if (!data || typeof data !== 'object') return ''
  const root = data as Record<string, unknown>
  const errorMessages = root.errorMessages
  if (Array.isArray(errorMessages) && errorMessages.length > 0) {
    const first = errorMessages[0]
    if (typeof first === 'string') return first
  }
  const message = root.message
  return typeof message === 'string' ? message : ''
}

/**
 * Jira Cloud workflow connector — lets a LaylaFlow workflow create and read
 * Jira issues (used in #67 — bug report to Jira ticket creator with duplicate
 * check, and #108 — court hearing & statutory filing deadline countdown).
 *
 * Auth: a Jira Cloud API token + the user's email (Basic auth base64 encoded
 * as "email:api_token"). The customer stores them on the connector credential
 * (basic_auth auth type, with username=email, password=api_token). API:
 * https://developer.atlassian.com/cloud/jira/platform/rest/v3/
 *
 * Operations cover the 150-template library's needs: get_issue, create_issue,
 * search_issues, add_comment, list_transitions.
 *
 * The Jira site (the subdomain on atlassian.net) is stored on the credential
 * as `site` (e.g. "acme" or "acme.atlassian.net").
 */
const jiraConnector: ConnectorDefinition = {
  key: 'jira',
  name: 'Jira',
  operations: {
    get_issue: {
      name: 'Get Issue',
      description: 'Get a single Jira issue by key (e.g. PROJ-123)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { auth, site } = jiraAuth(ctx)
        if (!auth) return { data: null, error: 'Jira email and API token are required (Basic auth)' }
        if (!site) return { data: null, error: 'Jira site (the atlassian.net subdomain) is required' }
        const issueKey = String(input.issue_key || input.key || '')
        if (!issueKey) return { data: null, error: 'issue_key is required' }

        try {
          const response = await fetchWithoutRedirects(`https://${site}/rest/api/3/issue/${encodeURIComponent(issueKey)}`, {
            method: 'GET',
            headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = jiraErrorMessage(data)
            return { data: null, error: msg || `Jira API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Jira request failed' }
        }
      },
    },
    create_issue: {
      name: 'Create Issue',
      description: 'Create a Jira issue. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { auth, site } = jiraAuth(ctx)
        if (!auth) return { data: null, error: 'Jira email and API token are required (Basic auth)' }
        if (!site) return { data: null, error: 'Jira site (the atlassian.net subdomain) is required' }
        const projectKey = String(input.project_key || ((input.project as Record<string, unknown> | undefined)?.key as string) || '')
        if (!projectKey) return { data: null, error: 'project_key (or project.key) is required' }
        const summary = String(input.summary || '')
        if (!summary) return { data: null, error: 'summary (the issue title) is required' }
        const issueType = String(input.issue_type || ((input.issuetype as Record<string, unknown> | undefined)?.name as string) || 'Task')

        const body: Record<string, unknown> = {
          fields: {
            project: { key: String(projectKey) },
            summary: String(summary),
            issuetype: { name: String(issueType) },
          },
        }
        if (input.description) {
          (body.fields as Record<string, unknown>).description = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: String(input.description) }] }] }
        }
        if (input.assignee_email) {
          (body.fields as Record<string, unknown>).assignee = { emailAddress: String(input.assignee_email) }
        }
        if (input.labels && Array.isArray(input.labels)) {
          (body.fields as Record<string, unknown>).labels = input.labels
        }
        if (input.priority) {
          (body.fields as Record<string, unknown>).priority = { name: String(input.priority) }
        }

        try {
          const response = await fetchWithoutRedirects(`https://${site}/rest/api/3/issue`, {
            method: 'POST',
            headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = jiraErrorMessage(data)
            return { data: null, error: msg || `Jira API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Jira request failed' }
        }
      },
    },
    search_issues: {
      name: 'Search Issues (JQL)',
      description: 'Run a JQL query against Jira and return the matching issues (max 100 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { auth, site } = jiraAuth(ctx)
        if (!auth) return { data: null, error: 'Jira email and API token are required (Basic auth)' }
        if (!site) return { data: null, error: 'Jira site (the atlassian.net subdomain) is required' }
        const jql = String(input.jql || '')
        if (!jql) return { data: null, error: 'jql (a Jira Query Language expression) is required' }
        const maxResults = clampPageSize(input.max_results, { fallback: 50, max: 100 })
        const body: Record<string, unknown> = { jql, maxResults }
        if (input.fields && Array.isArray(input.fields)) body.fields = input.fields

        try {
          const response = await fetchWithoutRedirects(`https://${site}/rest/api/3/search`, {
            method: 'POST',
            headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = jiraErrorMessage(data)
            return { data: null, error: msg || `Jira API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { issues: (data as Record<string, unknown>).issues || [], total: (data as Record<string, unknown>).total } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Jira request failed' }
        }
      },
    },
    add_comment: {
      name: 'Add Comment',
      description: 'Add a comment to a Jira issue. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { auth, site } = jiraAuth(ctx)
        if (!auth) return { data: null, error: 'Jira email and API token are required (Basic auth)' }
        if (!site) return { data: null, error: 'Jira site (the atlassian.net subdomain) is required' }
        const issueKey = String(input.issue_key || input.key || '')
        if (!issueKey) return { data: null, error: 'issue_key is required' }
        const comment = String(input.comment || '')
        if (!comment) return { data: null, error: 'comment is required' }

        const body: Record<string, unknown> = {
          body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: String(comment) }] }] },
        }

        try {
          const response = await fetchWithoutRedirects(`https://${site}/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`, {
            method: 'POST',
            headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = jiraErrorMessage(data)
            return { data: null, error: msg || `Jira API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Jira request failed' }
        }
      },
    },
    list_transitions: {
      name: 'List Transitions',
      description: 'List the available status transitions for a Jira issue (used before transitioning an issue)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { auth, site } = jiraAuth(ctx)
        if (!auth) return { data: null, error: 'Jira email and API token are required (Basic auth)' }
        if (!site) return { data: null, error: 'Jira site (the atlassian.net subdomain) is required' }
        const issueKey = String(input.issue_key || input.key || '')
        if (!issueKey) return { data: null, error: 'issue_key is required' }

        try {
          const response = await fetchWithoutRedirects(`https://${site}/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`, {
            method: 'GET',
            headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = jiraErrorMessage(data)
            return { data: null, error: msg || `Jira API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { transitions: (data as Record<string, unknown>).transitions || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Jira request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const { auth, site } = jiraAuth(ctx)
    if (!auth || !site) return false
    try {
      // The mypermissions endpoint is a cheap read that needs valid credentials.
      const response = await fetchWithoutRedirects(`https://${site}/rest/api/3/myself`, {
        headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('jira', probeError)
      return false
    }
  },
}

function jiraAuth(ctx: ConnectorContext): { auth: string; site: string } {
  const email = String(ctx.auth.username || '')
  const token = String(ctx.auth.password || ctx.auth.apiKey || '')
  if (!email || !token) return { auth: '', site: '' }
  const auth = Buffer.from(`${email}:${token}`).toString('base64')
  // "acme" or "acme.atlassian.net" only: the host receives the Basic-auth header, so it must
  // stay under atlassian.net (vendorHost rejects IPs, other domains, ports, paths and userinfo).
  const site = vendorHost((ctx.auth as Record<string, unknown>).site || '', '.atlassian.net')
  return { auth, site }
}

export default jiraConnector
