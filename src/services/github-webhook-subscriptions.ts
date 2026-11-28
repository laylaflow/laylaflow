import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'

const API_ROOT = 'https://api.github.com'
const API_VERSION = '2026-03-10'
const GITHUB_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/

export type GitHubWebhookState = {
  id: number
  active: boolean
  events: string[]
  url: string
}

function validateTarget(owner: string, repo: string): { owner: string; repo: string } {
  if (!GITHUB_NAME.test(owner) || owner.endsWith('.git')) throw new Error('GitHub owner must be a valid user or organization name')
  if (!GITHUB_NAME.test(repo) || repo === '.' || repo === '..' || repo.endsWith('.git')) throw new Error('GitHub repository name is invalid')
  return { owner, repo }
}

function validateEvents(events: string[]): string[] {
  if (!events.length || events.length > 20) throw new Error('Select between 1 and 20 GitHub webhook events')
  const normalized = [...new Set(events.map((event) => event.trim()))]
  if (normalized.some((event) => !/^[a-z][a-z0-9_]*$/.test(event) || event === '*')) {
    throw new Error('GitHub webhook events must be explicit event names such as push or pull_request')
  }
  return normalized
}

async function githubRequest(
  token: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: Record<string, unknown>,
): Promise<{ response: Response; data: Record<string, unknown> | null }> {
  if (!token.trim() || token.length > 2000) throw new Error('GitHub access token is invalid')
  const response = await fetchWithoutRedirects(`${API_ROOT}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'LaylaFlow',
      'X-GitHub-Api-Version': API_VERSION,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15_000),
  })
  if (response.status === 204 || response.status === 404) return { response, data: null }
  const data = await readBoundedJson<Record<string, unknown>>(response, 256 * 1024).catch(() => null)
  return { response, data }
}

function providerError(context: string, status: number, data: Record<string, unknown> | null): Error {
  const message = typeof data?.message === 'string' ? data.message.slice(0, 250) : ''
  return new Error(`${context} failed (HTTP ${status}${message ? `: ${message}` : ''})`)
}

function parseWebhook(data: Record<string, unknown> | null): GitHubWebhookState | null {
  if (!data) return null
  const config = data.config && typeof data.config === 'object' && !Array.isArray(data.config)
    ? data.config as Record<string, unknown>
    : {}
  if (
    typeof data.id !== 'number' ||
    typeof data.active !== 'boolean' ||
    !Array.isArray(data.events) ||
    data.events.some((event) => typeof event !== 'string') ||
    typeof config.url !== 'string'
  ) throw new Error('GitHub returned an invalid repository webhook representation')
  return { id: data.id, active: data.active, events: data.events as string[], url: config.url }
}

export async function createGitHubWebhookSubscription(
  token: string,
  owner: string,
  repo: string,
  url: string,
  secret: string,
  events: string[],
): Promise<{ id: number; events: string[] }> {
  const target = validateTarget(owner, repo)
  const parsedUrl = new URL(url)
  if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) throw new Error('GitHub webhook destination must be a valid HTTPS URL')
  if (!secret.trim() || secret.length > 500) throw new Error('GitHub webhook secret must contain 1 to 500 characters')
  const normalizedEvents = validateEvents(events)
  const { response, data } = await githubRequest(token, 'POST', `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/hooks`, {
    name: 'web',
    active: true,
    events: normalizedEvents,
    config: { url: parsedUrl.toString(), content_type: 'json', secret, insecure_ssl: '0' },
  })
  if (response.status !== 201) throw providerError('GitHub webhook creation', response.status, data)
  const hook = parseWebhook(data)
  if (!hook || !hook.id || hook.url !== parsedUrl.toString() || !hook.active) {
    if (hook?.id) {
      try { await deleteGitHubWebhookSubscription(token, target.owner, target.repo, hook.id) } catch { /* best-effort compensation */ }
    }
    throw new Error('GitHub did not confirm the requested active webhook destination')
  }
  return { id: hook.id, events: hook.events }
}

export async function getGitHubWebhookSubscription(
  token: string,
  owner: string,
  repo: string,
  hookId: number,
): Promise<GitHubWebhookState | null> {
  const target = validateTarget(owner, repo)
  if (!Number.isSafeInteger(hookId) || hookId < 1) throw new Error('GitHub webhook ID is invalid')
  const { response, data } = await githubRequest(token, 'GET', `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/hooks/${hookId}`)
  if (response.status === 404) return null
  if (!response.ok) throw providerError('GitHub webhook lookup', response.status, data)
  return parseWebhook(data)
}

export async function deleteGitHubWebhookSubscription(
  token: string,
  owner: string,
  repo: string,
  hookId: number,
): Promise<void> {
  const target = validateTarget(owner, repo)
  if (!Number.isSafeInteger(hookId) || hookId < 1) throw new Error('GitHub webhook ID is invalid')
  const { response, data } = await githubRequest(token, 'DELETE', `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/hooks/${hookId}`)
  if (response.status === 204 || response.status === 404) return
  throw providerError('GitHub webhook deletion', response.status, data)
}

export async function updateGitHubWebhookSubscription(
  token: string,
  owner: string,
  repo: string,
  hookId: number,
  updates: { events?: string[]; active?: boolean; secret?: string; url?: string },
): Promise<void> {
  const target = validateTarget(owner, repo)
  if (!Number.isSafeInteger(hookId) || hookId < 1) throw new Error('GitHub webhook ID is invalid')
  const body: Record<string, unknown> = {}
  if (updates.events) body.events = validateEvents(updates.events)
  if (updates.active !== undefined) body.active = updates.active
  if (updates.secret !== undefined || updates.url !== undefined) {
    const config: Record<string, string> = { content_type: 'json', insecure_ssl: '0' }
    if (updates.secret !== undefined) {
      if (!updates.secret.trim() || updates.secret.length > 500) throw new Error('GitHub webhook secret must contain 1 to 500 characters')
      config.secret = updates.secret
    }
    if (updates.url !== undefined) {
      const parsedUrl = new URL(updates.url)
      if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) throw new Error('GitHub webhook destination must be a valid HTTPS URL')
      config.url = parsedUrl.toString()
    }
    body.config = config
  }
  if (!Object.keys(body).length) throw new Error('At least one GitHub webhook setting is required')
  const { response, data } = await githubRequest(token, 'PATCH', `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/hooks/${hookId}`, body)
  if (!response.ok) throw providerError('GitHub webhook update', response.status, data)
}
