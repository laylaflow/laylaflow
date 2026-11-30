import { fetchToPublicHost } from './http-client'
import { publicHttpsBaseUrl } from './host-safety'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'
import { recordProbeFailure } from './probe-diagnostics'

import { readBoundedJson } from '@/services/http-utils'

/**
 * WordPress connector: the REST API of the customer's own site (self-hosted or WordPress.com Business).
 * Auth: HTTP Basic with the WordPress username and an Application Password (Users > Profile >
 * Application Passwords), never the login password. The site is a host the customer chose, so it is
 * https-only and public (publicHttpsBaseUrl) and every request goes through the DNS-pinned
 * fetchToPublicHost. API: https://developer.wordpress.org/rest-api/reference/
 */
const POST_STATUSES = ['draft', 'publish', 'pending', 'private', 'future']

function siteBase(ctx: ConnectorContext): string {
  const site = publicHttpsBaseUrl((ctx.auth as Record<string, unknown>).baseUrl || (ctx.auth as Record<string, unknown>).site || '')
  return site ? `${site}/wp-json/wp/v2` : ''
}

function authHeader(ctx: ConnectorContext): string | null {
  const user = String(ctx.auth.username || '')
  const password = String(ctx.auth.password || ctx.auth.apiKey || '')
  return user && password ? 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64') : null
}

function wpError(data: unknown, status: number): string {
  const message = (data as Record<string, unknown> | null)?.message
  return typeof message === 'string' && message ? message : `WordPress API error ${status}`
}

async function call(
  ctx: ConnectorContext,
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>,
): Promise<ConnectorResponse> {
  const base = siteBase(ctx)
  if (!base) return { data: null, error: 'WordPress site URL is required (an https address, for example https://example.com)' }
  const authorization = authHeader(ctx)
  if (!authorization) return { data: null, error: 'WordPress username and Application Password are required' }
  try {
    const response = await fetchToPublicHost(`${base}${path}`, {
      method,
      headers: { Authorization: authorization, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const data = await readBoundedJson(response)
    if (!response.ok) return { data, error: wpError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
    return { data }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'WordPress request failed' }
  }
}

function id(input: Record<string, unknown>, field: string): string | null {
  const value = String(input[field] ?? '').trim()
  return /^\d{1,12}$/.test(value) ? value : null
}

/** Only the fields a post may carry; anything else in the input is ignored. */
function postFields(input: Record<string, unknown>): { fields: Record<string, unknown>; error?: string } {
  const fields: Record<string, unknown> = {}
  if (typeof input.title === 'string') fields.title = input.title
  if (typeof input.content === 'string') fields.content = input.content
  if (typeof input.excerpt === 'string') fields.excerpt = input.excerpt
  if (input.status !== undefined && input.status !== '') {
    const status = String(input.status)
    if (!POST_STATUSES.includes(status)) return { fields, error: `status must be one of ${POST_STATUSES.join(', ')}` }
    fields.status = status
  }
  if (input.categories !== undefined && input.categories !== '') {
    const ids = (Array.isArray(input.categories) ? input.categories : String(input.categories).split(','))
      .map(value => String(value).trim()).filter(Boolean)
    if (ids.some(value => !/^\d{1,12}$/.test(value))) return { fields, error: 'categories must be category IDs, for example 3,7' }
    fields.categories = ids.map(Number)
  }
  return { fields }
}

const wordpressConnector: ConnectorDefinition = {
  key: 'wordpress',
  name: 'WordPress',
  operations: {
    get_user: {
      name: 'Get Current User',
      description: 'Get the WordPress user the credentials belong to',
      execute: ctx => call(ctx, 'GET', '/users/me?context=edit'),
    },
    list_posts: {
      name: 'List Posts',
      description: 'List posts, newest first',
      async execute(ctx, input) {
        const perPage = clampPageSize(Number(input.per_page || 10), { fallback: 10, max: 100 })
        const status = String(input.status || '')
        if (status && !POST_STATUSES.includes(status)) return { data: null, error: `status must be one of ${POST_STATUSES.join(', ')}` }
        const query = new URLSearchParams({ per_page: String(perPage), orderby: 'date', order: 'desc' })
        if (status) query.set('status', status)
        if (typeof input.search === 'string' && input.search.trim()) query.set('search', input.search.trim().slice(0, 200))
        const result = await call(ctx, 'GET', `/posts?${query}`)
        return result.error ? result : { data: { posts: Array.isArray(result.data) ? result.data : [] } }
      },
    },
    get_post: {
      name: 'Get Post',
      description: 'Get one post by ID',
      async execute(ctx, input) {
        const postId = id(input, 'post_id')
        if (!postId) return { data: null, error: 'post_id (a number) is required' }
        return call(ctx, 'GET', `/posts/${postId}?context=edit`)
      },
    },
    create_post: {
      name: 'Create Post',
      description: 'Create a post. It is saved as a draft unless status is set to publish. Writes data.',
      async execute(ctx, input) {
        const { fields, error } = postFields(input)
        if (error) return { data: null, error }
        if (typeof fields.title !== 'string' || !fields.title.trim()) return { data: null, error: 'title is required' }
        return call(ctx, 'POST', '/posts', { status: 'draft', ...fields })
      },
    },
    update_post: {
      name: 'Update Post',
      description: 'Change the title, content, excerpt, status or categories of a post. Writes data.',
      async execute(ctx, input) {
        const postId = id(input, 'post_id')
        if (!postId) return { data: null, error: 'post_id (a number) is required' }
        const { fields, error } = postFields(input)
        if (error) return { data: null, error }
        if (Object.keys(fields).length === 0) return { data: null, error: 'Give at least one field to change' }
        return call(ctx, 'POST', `/posts/${postId}`, fields)
      },
    },
    list_comments: {
      name: 'List Comments',
      description: 'List comments, newest first. Optionally only those on one post.',
      async execute(ctx, input) {
        const perPage = clampPageSize(Number(input.per_page || 20), { fallback: 20, max: 100 })
        const query = new URLSearchParams({ per_page: String(perPage), orderby: 'date', order: 'desc' })
        if (input.post_id !== undefined && input.post_id !== '') {
          const postId = id(input, 'post_id')
          if (!postId) return { data: null, error: 'post_id must be a number' }
          query.set('post', postId)
        }
        const result = await call(ctx, 'GET', `/comments?${query}`)
        return result.error ? result : { data: { comments: Array.isArray(result.data) ? result.data : [] } }
      },
    },
    reply_to_comment: {
      name: 'Reply to Comment',
      description: 'Reply to a comment as the connected user. Writes data.',
      async execute(ctx, input) {
        const postId = id(input, 'post_id')
        const parentId = id(input, 'comment_id')
        const content = String(input.content || '').trim()
        if (!postId) return { data: null, error: 'post_id (the post the comment is on) is required' }
        if (!parentId) return { data: null, error: 'comment_id (the comment to reply to) is required' }
        if (!content) return { data: null, error: 'content (the reply text) is required' }
        return call(ctx, 'POST', '/comments', { post: Number(postId), parent: Number(parentId), content })
      },
    },
    list_categories: {
      name: 'List Categories',
      description: 'List post categories (use their IDs when creating a post)',
      async execute(ctx, input) {
        const perPage = clampPageSize(Number(input.per_page || 50), { fallback: 50, max: 100 })
        const result = await call(ctx, 'GET', `/categories?per_page=${perPage}`)
        return result.error ? result : { data: { categories: Array.isArray(result.data) ? result.data : [] } }
      },
    },
  },

  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await wordpressConnector.operations.get_user.execute(ctx, {})
      if (result.error) { recordProbeFailure('wordpress', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('wordpress', probeError); return false }
  },
}

export default wordpressConnector
