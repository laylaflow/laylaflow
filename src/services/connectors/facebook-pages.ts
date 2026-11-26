import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'
import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

const GRAPH = 'https://graph.facebook.com/v21.0'

function tokenFrom(ctx: ConnectorContext): string {
  const auth = ctx.auth as Record<string, unknown>
  return String(auth.accessToken || auth.access_token || auth.apiKey || auth.token || '')
}

function pageIdFrom(ctx: ConnectorContext, input: Record<string, unknown>): string {
  const auth = ctx.auth as Record<string, unknown>
  return String(input.page_id || auth.page_id || auth.pageId || '').trim()
}

async function graphRequest(
  ctx: ConnectorContext,
  path: string,
  method: 'GET' | 'POST',
  params: Record<string, string>,
): Promise<ConnectorResponse> {
  const token = tokenFrom(ctx)
  if (!token) return { data: null, error: 'Facebook Pages access token is required', code: 'AUTH_MISSING', retryable: false }
  const url = `${GRAPH}/${path.split('/').map(encodeURIComponent).join('/')}`
  const query = method === 'GET' ? `?${new URLSearchParams({ ...params, access_token: token }).toString()}` : ''
  try {
    const response = await fetchWithoutRedirects(`${url}${query}`, {
      method,
      headers: { Accept: 'application/json', ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
      ...(method === 'POST' ? { body: new URLSearchParams({ ...params, access_token: token }).toString() } : {}),
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const body = await readBoundedJson<Record<string, unknown>>(response)
    if (!response.ok) {
      const providerMessage = body.error && typeof body.error === 'object' ? (body.error as Record<string, unknown>).message : null
      return {
        data: null,
        error: typeof providerMessage === 'string' ? providerMessage : `Facebook Graph API error ${response.status}`,
        ...providerStatusFields(response.status, response.headers.get('retry-after')),
      }
    }
    return { data: body }
  } catch (error) {
    return { data: null, error: error instanceof Error ? error.message : 'Facebook Pages request failed', code: 'PROVIDER_REQUEST_FAILED', retryable: false }
  }
}

const facebookPagesConnector: ConnectorDefinition = {
  key: 'facebook_pages',
  name: 'Facebook Pages',
  operations: {
    get_page: {
      name: 'Get Page',
      description: 'Read the connected Facebook Page profile and public metrics',
      async execute(ctx, input) {
        const pageId = pageIdFrom(ctx, input)
        if (!pageId) return { data: null, error: 'page_id is required (or configure it on the credential)', code: 'INVALID_INPUT', retryable: false }
        const result = await graphRequest(ctx, pageId, 'GET', { fields: 'id,name,category,about,fan_count,link' })
        return result.error ? result : { data: { page: result.data } }
      },
    },
    list_posts: {
      name: 'List Page Posts',
      description: 'List recent posts published by the connected Facebook Page',
      async execute(ctx, input) {
        const pageId = pageIdFrom(ctx, input)
        if (!pageId) return { data: null, error: 'page_id is required (or configure it on the credential)', code: 'INVALID_INPUT', retryable: false }
        const limit = clampPageSize(input.limit, { fallback: 25, max: 100 })
        const result = await graphRequest(ctx, `${pageId}/posts`, 'GET', {
          fields: 'id,message,created_time,permalink_url,attachments',
          limit: String(limit),
        })
        if (result.error) return result
        const body = result.data as Record<string, unknown>
        return { data: { posts: Array.isArray(body.data) ? body.data : [], paging: body.paging ?? null } }
      },
    },
    get_post: {
      name: 'Get Post',
      description: 'Read a Facebook Page post by its Graph API ID',
      async execute(ctx, input) {
        const postId = String(input.post_id || '').trim()
        if (!postId) return { data: null, error: 'post_id is required', code: 'INVALID_INPUT', retryable: false }
        const result = await graphRequest(ctx, postId, 'GET', { fields: 'id,message,created_time,permalink_url,attachments,shares' })
        return result.error ? result : { data: { post: result.data } }
      },
    },
    create_post: {
      name: 'Create Page Post',
      description: 'Publish a text or link post to the connected Facebook Page',
      async execute(ctx, input) {
        const pageId = pageIdFrom(ctx, input)
        const message = typeof input.message === 'string' ? input.message.trim() : ''
        const link = typeof input.link === 'string' ? input.link.trim() : ''
        if (!pageId) return { data: null, error: 'page_id is required (or configure it on the credential)', code: 'INVALID_INPUT', retryable: false }
        if (!message) return { data: null, error: 'message is required', code: 'INVALID_INPUT', retryable: false }
        if (message.length > 63206) return { data: null, error: 'message exceeds Facebook Page post length limit', code: 'INVALID_INPUT', retryable: false }
        if (link && (!/^https:\/\//i.test(link) || link.length > 2048)) return { data: null, error: 'link must be a valid HTTPS URL no longer than 2048 characters', code: 'INVALID_INPUT', retryable: false }
        const result = await graphRequest(ctx, `${pageId}/feed`, 'POST', { message, ...(link ? { link } : {}) })
        if (result.error) return result
        const body = result.data as Record<string, unknown>
        return { data: { id: body.id, post: body } }
      },
    },
    list_comments: {
      name: 'List Post Comments',
      description: 'Read comments on a Facebook Page post',
      async execute(ctx, input) {
        const postId = String(input.post_id || '').trim()
        if (!postId) return { data: null, error: 'post_id is required', code: 'INVALID_INPUT', retryable: false }
        const limit = clampPageSize(input.limit, { fallback: 25, max: 100 })
        const result = await graphRequest(ctx, `${postId}/comments`, 'GET', {
          fields: 'id,message,from,created_time,like_count',
          limit: String(limit),
        })
        if (result.error) return result
        const body = result.data as Record<string, unknown>
        return { data: { comments: Array.isArray(body.data) ? body.data : [], paging: body.paging ?? null } }
      },
    },
    reply_to_comment: {
      name: 'Reply to Comment',
      description: 'Publish a reply to a comment on a Facebook Page post',
      async execute(ctx, input) {
        const commentId = String(input.comment_id || '').trim()
        const message = typeof input.message === 'string' ? input.message.trim() : ''
        if (!commentId) return { data: null, error: 'comment_id is required', code: 'INVALID_INPUT', retryable: false }
        if (!message) return { data: null, error: 'message is required', code: 'INVALID_INPUT', retryable: false }
        if (message.length > 8000) return { data: null, error: 'reply exceeds Facebook comment length limit', code: 'INVALID_INPUT', retryable: false }
        const result = await graphRequest(ctx, `${commentId}/comments`, 'POST', { message })
        if (result.error) return result
        const body = result.data as Record<string, unknown>
        return { data: { id: body.id, comment: body } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    if (!tokenFrom(ctx)) return false
    const result = await graphRequest(ctx, 'me', 'GET', { fields: 'id,name' })
    if (result.error) {
      recordProbeFailure('facebook_pages', new Error(result.error))
      return false
    }
    return Boolean(result.data && typeof result.data === 'object' && (result.data as Record<string, unknown>).id)
  },
}

export default facebookPagesConnector
