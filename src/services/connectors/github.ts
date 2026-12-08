import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPage, clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'
/**
 * GitHub connector — uses Personal Access Token (bearer_token auth type).
 * REST API v3: https://docs.github.com/en/rest
 */

const GITHUB_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/
const MAX_PR_FILES = 300
const MAX_PATCH_CHARS = 20_000
const MAX_COMMENT_CHARS = 65_000

function readRepositoryTarget(input: Record<string, unknown>): { owner: string; repo: string } | { error: string } {
  const { owner, repo } = input
  if (typeof owner !== 'string' || !GITHUB_NAME.test(owner) || owner.endsWith('.git')) return { error: 'owner must be a GitHub user or organization name' }
  if (typeof repo !== 'string' || !GITHUB_NAME.test(repo) || repo === '.' || repo === '..') return { error: 'repo must be a repository name' }
  return { owner, repo }
}

/** owner, repo and pull request number from operation input, or an error. Keeps odd values out of the URL path. */
function readPullRequestTarget(input: Record<string, unknown>): { owner: string; repo: string; number: number } | { error: string } {
  const target = readRepositoryTarget(input)
  if ('error' in target) return target
  const number = Number(input.number)
  if (!Number.isSafeInteger(number) || number < 1) return { error: 'number must be a pull request number' }
  return { ...target, number }
}

const githubConnector: ConnectorDefinition = {
  key: 'github',
  name: 'GitHub',
  operations: {
    create_issue: {
      name: 'Create Issue',
      description: 'Create a new issue in a repository. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        if (!token) return { data: null, error: 'GitHub access token is required' }

        const target = readRepositoryTarget(input)
        if ('error' in target) return { data: null, error: target.error }
        const { title, body, labels, assignees } = input
        if (typeof title !== 'string' || !title.trim()) return { data: null, error: 'title is required' }

        const issueBody: Record<string, unknown> = { title: String(title) }
        if (body) issueBody.body = String(body)
        if (labels) issueBody.labels = labels
        if (assignees) issueBody.assignees = assignees

        try {
          const response = await fetchWithoutRedirects(`https://api.github.com/repos/${target.owner}/${target.repo}/issues`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
              Accept: 'application/vnd.github.v3+json',
              'User-Agent': 'LaylaFlow',
            },
            body: JSON.stringify(issueBody),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const raw = await readBoundedJson<unknown>(response)
          if (!response.ok) {
            const errorBody = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
            const msg = typeof errorBody.message === 'string' ? errorBody.message : ''
            return { data: raw, error: msg || `GitHub API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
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

        const target = readRepositoryTarget(input)
        if ('error' in target) return { data: null, error: target.error }
        const { state = 'open', sort = 'created', direction = 'desc', page = 1, per_page = 30 } = input
        if (!['open', 'closed', 'all'].includes(String(state))) return { data: null, error: 'state must be open, closed, or all' }
        if (!['created', 'updated', 'popularity', 'long-running'].includes(String(sort))) return { data: null, error: 'sort must be created, updated, popularity, or long-running' }
        if (!['asc', 'desc'].includes(String(direction))) return { data: null, error: 'direction must be asc or desc' }

        const params = new URLSearchParams({
          state: String(state),
          sort: String(sort),
          direction: String(direction),
          page: String(clampPage(page)),
          per_page: String(clampPageSize(per_page, { fallback: 30, max: 100 })),
        })

        try {
          const response = await fetchWithoutRedirects(`https://api.github.com/repos/${target.owner}/${target.repo}/pulls?${params.toString()}`, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/vnd.github.v3+json',
              'User-Agent': 'LaylaFlow',
            },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: `GitHub API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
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
      description: 'Create a repository webhook. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        if (!token) return { data: null, error: 'GitHub access token is required' }

        const target = readRepositoryTarget(input)
        if ('error' in target) return { data: null, error: target.error }
        const { callback_url, events = ['push'], secret, active = true } = input
        if (typeof callback_url !== 'string' || !callback_url.trim()) return { data: null, error: 'callback_url is required' }
        if (!Array.isArray(events) || events.length === 0 || events.some(event => typeof event !== 'string' || !event.trim())) return { data: null, error: 'events must be a non-empty array of event names' }

        try {
          const response = await fetchWithoutRedirects(`https://api.github.com/repos/${target.owner}/${target.repo}/hooks`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
              Accept: 'application/vnd.github.v3+json',
              'User-Agent': 'LaylaFlow',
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
            return { data, error: msg || `GitHub API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { webhookId: data.id, url: data.html_url } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'GitHub request failed' }
        }
      },
    },
    list_pr_files: {
      name: 'List Pull Request Files',
      description: 'List the files changed by a pull request, with their diffs',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        if (!token) return { data: null, error: 'GitHub access token is required' }
        const target = readPullRequestTarget(input)
        if ('error' in target) return { data: null, error: target.error }
        const configured = Number(input.max_files)
        const maxFiles = Number.isFinite(configured) && configured >= 1 ? Math.min(MAX_PR_FILES, Math.trunc(configured)) : 100
        const files: Array<Record<string, unknown>> = []
        let truncated = false
        try {
          for (let page = 1; files.length < maxFiles; page++) {
            const response = await fetchWithoutRedirects(
              `https://api.github.com/repos/${target.owner}/${target.repo}/pulls/${target.number}/files?per_page=100&page=${page}`,
              { method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github.v3+json', 'User-Agent': 'LaylaFlow' }, signal: ctx.signal ?? AbortSignal.timeout(30000) },
            )
            const data = await readBoundedJson<unknown>(response)
            if (!response.ok) {
              const body = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {}
              return { data: null, error: typeof body.message === 'string' && body.message ? `GitHub: ${body.message}` : `GitHub API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
            }
            if (!Array.isArray(data)) return { data: null, error: 'GitHub API returned an invalid file list' }
            for (let i = 0; i < data.length; i++) {
              const item = data[i]
              if (!item || typeof item !== 'object') return { data: null, error: 'GitHub returned an invalid file entry' }
              if (files.length >= maxFiles) { truncated = true; break }
              const file = item as Record<string, unknown>
              const patch = typeof file.patch === 'string' ? file.patch : ''
              files.push({
                filename: file.filename, status: file.status, additions: file.additions, deletions: file.deletions, changes: file.changes,
                patch: patch.length > MAX_PATCH_CHARS ? patch.slice(0, MAX_PATCH_CHARS) : patch,
                patchTruncated: patch.length > MAX_PATCH_CHARS,
              })
            }
            // A full page that ended exactly at the limit may still have more files after it.
            if (truncated || data.length < 100) break
            if (files.length >= maxFiles) { truncated = true; break }
          }
          return { data: { files, count: files.length, truncated } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'GitHub request failed' }
        }
      },
    },
    create_pr_comment: {
      name: 'Comment on Pull Request',
      description: 'Post a comment on a pull request. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        if (!token) return { data: null, error: 'GitHub access token is required' }
        const target = readPullRequestTarget(input)
        if ('error' in target) return { data: null, error: target.error }
        const text = typeof input.body === 'string' ? input.body.trim() : ''
        if (!text) return { data: null, error: 'The comment text is empty' }
        const body = text.length > MAX_COMMENT_CHARS ? `${text.slice(0, MAX_COMMENT_CHARS)}\n\n(comment shortened)` : text
        try {
          // Pull requests are issues for comments, so this is the issue comments endpoint.
          const response = await fetchWithoutRedirects(`https://api.github.com/repos/${target.owner}/${target.repo}/issues/${target.number}/comments`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/vnd.github.v3+json', 'User-Agent': 'LaylaFlow' },
            body: JSON.stringify({ body }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const raw = await readBoundedJson<unknown>(response)
          const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
          if (!response.ok) return { data: null, error: typeof data.message === 'string' && data.message ? `GitHub: ${data.message}` : `GitHub API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { commentId: data.id, url: data.html_url } }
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

        const target = readRepositoryTarget(input)
        if ('error' in target) return { data: null, error: target.error }
        const { path, ref } = input
        if (typeof path !== 'string' || !path.trim() || path.startsWith('/') || path.split('/').some(segment => !segment || segment === '.' || segment === '..')) {
          return { data: null, error: 'path must be a repository-relative file path' }
        }

        const encodedPath = path.split('/').map(encodeURIComponent).join('/')
        const params = ref ? `?ref=${encodeURIComponent(String(ref))}` : ''
        try {
          const response = await fetchWithoutRedirects(
            `https://api.github.com/repos/${target.owner}/${target.repo}/contents/${encodedPath}${params}`,
            {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/vnd.github.v3+json',
                'User-Agent': 'LaylaFlow',
              },
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            },
          )
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: `GitHub API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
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
        headers: { Authorization: `Bearer ${ctx.auth.accessToken}`, 'User-Agent': 'LaylaFlow' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('github', probeError)
      return false
    }
  },
}

export default githubConnector
