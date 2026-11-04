import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'

import { readBoundedJson } from '@/services/http-utils'
/**
 * GitHub connector — uses Personal Access Token (bearer_token auth type).
 * REST API v3: https://docs.github.com/en/rest
 */
const githubConnector: ConnectorDefinition = {
  key: 'github',
  name: 'GitHub',
  operations: {
    create_issue: {
      name: 'Create Issue',
      description: 'Create a new issue in a repository',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        if (!token) return { data: null, error: 'GitHub access token is required' }

        const { owner, repo, title, body, labels, assignees } = input
        if (!owner || !repo || !title) return { data: null, error: 'owner, repo, and title are required' }

        const issueBody: Record<string, unknown> = { title: String(title) }
        if (body) issueBody.body = String(body)
        if (labels) issueBody.labels = labels
        if (assignees) issueBody.assignees = assignees

        try {
          const response = await fetchWithoutRedirects(`https://api.github.com/repos/${owner}/${repo}/issues`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
              Accept: 'application/vnd.github.v3+json',
              'User-Agent': 'FlowPilot',
            },
            body: JSON.stringify(issueBody),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const raw = await readBoundedJson<unknown>(response)
          if (!response.ok) {
            const errorBody = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
            const msg = typeof errorBody.message === 'string' ? errorBody.message : ''
            return { data: raw, error: msg || `GitHub API error ${response.status}` }
          }
          const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
          return { data: { issueNumber: data.number, url: data.html_url, state: data.state } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'GitHub request failed' }
        }
      },
    },
    list_prs: {
      name: 'List Pull Requests',
      description: 'List pull requests in a repository',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        if (!token) return { data: null, error: 'GitHub access token is required' }

        const { owner, repo, state = 'open', sort = 'created', direction = 'desc', page = 1, per_page = 30 } = input
        if (!owner || !repo) return { data: null, error: 'owner and repo are required' }

        const params = new URLSearchParams({
          state: String(state),
          sort: String(sort),
          direction: String(direction),
          page: String(Number(page)),
          per_page: String(Number(per_page)),
        })

        try {
          const response = await fetchWithoutRedirects(`https://api.github.com/repos/${owner}/${repo}/pulls?${params.toString()}`, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/vnd.github.v3+json',
              'User-Agent': 'FlowPilot',
            },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: `GitHub API error ${response.status}` }
          }
          if (!Array.isArray(data)) return { data, error: 'GitHub API returned an invalid pull request payload' }
          const pullRequests = data.map((item: unknown) => {
            if (!item || typeof item !== 'object') throw new Error('GitHub returned an invalid pull request item')
            const pr = item as Record<string, unknown>
            return ({
            number: pr.number,
            title: pr.title,
            state: pr.state,
            author: (pr.user as Record<string, unknown>)?.login,
            url: pr.html_url,
            draft: pr.draft,
            mergedAt: pr.merged_at,
            })
          })
          return { data: { pullRequests } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'GitHub request failed' }
        }
      },
    },
    create_webhook: {
      name: 'Create Webhook',
      description: 'Create a repository webhook',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        if (!token) return { data: null, error: 'GitHub access token is required' }

        const { owner, repo, callback_url, events = ['push'], secret, active = true } = input
        if (!owner || !repo || !callback_url) return { data: null, error: 'owner, repo, and callback_url are required' }

        try {
          const response = await fetchWithoutRedirects(`https://api.github.com/repos/${owner}/${repo}/hooks`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
              Accept: 'application/vnd.github.v3+json',
              'User-Agent': 'FlowPilot',
            },
            body: JSON.stringify({
              name: 'web',
              config: { url: String(callback_url), content_type: 'json', secret: secret ? String(secret) : undefined },
              events: events as string[],
              active: Boolean(active),
            }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `GitHub API error ${response.status}` }
          }
          return { data: { webhookId: data.id, url: data.html_url } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'GitHub request failed' }
        }
      },
    },
    get_file_contents: {
      name: 'Get File Contents',
      description: 'Read file contents from a repository',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        if (!token) return { data: null, error: 'GitHub access token is required' }

        const { owner, repo, path, ref } = input
        if (!owner || !repo || !path) return { data: null, error: 'owner, repo, and path are required' }

        const params = ref ? `?ref=${encodeURIComponent(String(ref))}` : ''
        try {
          const response = await fetchWithoutRedirects(
            `https://api.github.com/repos/${owner}/${repo}/contents/${encodeURIComponent(String(path))}${params}`,
            {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/vnd.github.v3+json',
                'User-Agent': 'FlowPilot',
              },
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            },
          )
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: `GitHub API error ${response.status}` }
          }
          let content: string | null = null
          if (data.encoding === 'base64' && data.content) {
            content = Buffer.from((data.content as string).replace(/\n/g, ''), 'base64').toString('utf-8')
          }
          return { data: { name: data.name, path: data.path, sha: data.sha, content, size: data.size } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'GitHub request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    if (!ctx.auth.accessToken) return false
    try {
      const response = await fetchWithoutRedirects('https://api.github.com/user', {
        headers: { Authorization: `Bearer ${ctx.auth.accessToken}`, 'User-Agent': 'FlowPilot' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch {
      return false
    }
  },
}

export default githubConnector
