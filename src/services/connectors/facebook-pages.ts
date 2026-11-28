import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'
import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'
import { GRAPH_VERSION } from '@/services/meta-oauth'

const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`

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
  verb: 'GET' | 'POST' | 'DELETE',
  params: Record<string, string>,
  base: string = GRAPH,
): Promise<ConnectorResponse> {
  const token = tokenFrom(ctx)
  if (!token) return { data: null, error: 'Facebook Pages access token is required', code: 'AUTH_MISSING', retryable: false }
  // Graph accepts deletes as a POST with method=delete, which keeps the token in the body instead of the URL.
  const method: 'GET' | 'POST' = verb === 'GET' ? 'GET' : 'POST'
  if (verb === 'DELETE') params = { ...params, method: 'delete' }
  const url = `${base}/${path.split('/').map(encodeURIComponent).join('/')}`
  const query = method === 'GET' ? `?${new URLSearchParams(params).toString()}` : ''
  try {
    const response = await fetchWithoutRedirects(`${url}${query}`, {
      method,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      ...(method === 'POST' ? { body: new URLSearchParams(params).toString() } : {}),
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

const GRAPH_VIDEO = `https://graph-video.facebook.com/${GRAPH_VERSION}`
const RUPLOAD = `https://rupload.facebook.com/video-upload/${GRAPH_VERSION}`
const GRAPH_ID = /^[0-9_]{3,60}$/

const invalid = (error: string): ConnectorResponse => ({ data: null, error, code: 'INVALID_INPUT', retryable: false })
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
function idFrom(input: Record<string, unknown>, key: string): string | null {
  const value = String(input[key] ?? '').trim()
  return GRAPH_ID.test(value) ? value : null
}
function httpsUrl(value: unknown): string | null {
  const url = text(value)
  return /^https:\/\//i.test(url) && url.length <= 2048 ? url : null
}
function listOf(result: ConnectorResponse, name: string): ConnectorResponse {
  if (result.error) return result
  const body = result.data as Record<string, unknown>
  return { data: { [name]: Array.isArray(body.data) ? body.data : [], paging: body.paging ?? null } }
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

    get_post_reactions: {
      name: 'Get Post Reactions',
      description: 'Return the number of reactions on a post',
      async execute(ctx, input) {
        const postId = idFrom(input, 'post_id')
        if (!postId) return invalid('post_id is required')
        const result = await graphRequest(ctx, `${postId}/reactions`, 'GET', { summary: 'total_count', limit: '0' })
        if (result.error) return result
        const summary = ((result.data as Record<string, unknown>).summary ?? {}) as Record<string, unknown>
        return { data: { post_id: postId, total_count: Number(summary.total_count ?? 0) } }
      },
    },
    create_post_with_photos: {
      name: 'Create a Post with Photos',
      description: 'Publish one post with several photos (2 to 10 image URLs)',
      async execute(ctx, input) {
        const pageId = pageIdFrom(ctx, input)
        if (!pageId) return invalid('page_id is required (or configure it on the credential)')
        const urls = (Array.isArray(input.photo_urls) ? input.photo_urls : String(input.photo_urls ?? '').split(/[\n,]+/)).map(httpsUrl).filter((u): u is string => !!u)
        if (urls.length < 1 || urls.length > 10) return invalid('photo_urls needs 1 to 10 HTTPS image URLs')
        const message = text(input.message)
        if (message.length > 63206) return invalid('message exceeds Facebook Page post length limit')
        const media: Record<string, string> = {}
        for (const [index, url] of urls.entries()) {
          const uploaded = await graphRequest(ctx, `${pageId}/photos`, 'POST', { url, published: 'false' })
          if (uploaded.error) return uploaded
          media[`attached_media[${index}]`] = JSON.stringify({ media_fbid: String((uploaded.data as Record<string, unknown>).id) })
        }
        const result = await graphRequest(ctx, `${pageId}/feed`, 'POST', { ...(message ? { message } : {}), ...media })
        if (result.error) return result
        const body = result.data as Record<string, unknown>
        return { data: { id: body.id, photo_count: urls.length } }
      },
    },
    edit_post: {
      name: 'Edit a Post',
      description: 'Change the text of a post the Page published',
      async execute(ctx, input) {
        const postId = idFrom(input, 'post_id')
        const message = text(input.message)
        if (!postId) return invalid('post_id is required')
        if (!message) return invalid('message is required')
        if (message.length > 63206) return invalid('message exceeds Facebook Page post length limit')
        const result = await graphRequest(ctx, postId, 'POST', { message })
        return result.error ? result : { data: { id: postId, success: true } }
      },
    },
    delete_post: {
      name: 'Delete a Post',
      description: 'Delete a post the Page published',
      async execute(ctx, input) {
        const postId = idFrom(input, 'post_id')
        if (!postId) return invalid('post_id is required')
        const result = await graphRequest(ctx, postId, 'DELETE', {})
        return result.error ? result : { data: { id: postId, deleted: true } }
      },
    },
    like_post: {
      name: 'Like a Post',
      description: 'Like a post or comment as the Page',
      async execute(ctx, input) {
        const objectId = idFrom(input, 'post_id')
        if (!objectId) return invalid('post_id is required')
        const result = await graphRequest(ctx, `${objectId}/likes`, 'POST', {})
        return result.error ? result : { data: { id: objectId, liked: true } }
      },
    },
    unlike_post: {
      name: 'Unlike a Post',
      description: 'Remove the Page\'s like from a post or comment',
      async execute(ctx, input) {
        const objectId = idFrom(input, 'post_id')
        if (!objectId) return invalid('post_id is required')
        const result = await graphRequest(ctx, `${objectId}/likes`, 'DELETE', {})
        return result.error ? result : { data: { id: objectId, liked: false } }
      },
    },
    list_videos: {
      name: 'List Videos',
      description: 'List videos on the Page',
      async execute(ctx, input) {
        const pageId = pageIdFrom(ctx, input)
        if (!pageId) return invalid('page_id is required (or configure it on the credential)')
        const limit = clampPageSize(input.limit, { fallback: 25, max: 100 })
        return listOf(await graphRequest(ctx, `${pageId}/videos`, 'GET', { fields: 'id,title,description,created_time,length,permalink_url,source', limit: String(limit) }), 'videos')
      },
    },
    get_video: {
      name: 'Get a Video',
      description: 'Read one video by its ID',
      async execute(ctx, input) {
        const videoId = idFrom(input, 'video_id')
        if (!videoId) return invalid('video_id is required')
        const result = await graphRequest(ctx, videoId, 'GET', { fields: 'id,title,description,created_time,length,permalink_url,source,status' })
        return result.error ? result : { data: { video: result.data } }
      },
    },
    upload_video: {
      name: 'Upload a Video',
      description: 'Publish a video to the Page from a public HTTPS video URL',
      async execute(ctx, input) {
        const pageId = pageIdFrom(ctx, input)
        const fileUrl = httpsUrl(input.file_url)
        if (!pageId) return invalid('page_id is required (or configure it on the credential)')
        if (!fileUrl) return invalid('file_url must be a public HTTPS video URL')
        const title = text(input.title)
        const description = text(input.description)
        const result = await graphRequest(ctx, `${pageId}/videos`, 'POST', { file_url: fileUrl, ...(title ? { title } : {}), ...(description ? { description } : {}) }, GRAPH_VIDEO)
        if (result.error) return result
        return { data: { id: (result.data as Record<string, unknown>).id ?? null } }
      },
    },
    update_video: {
      name: 'Update a Video',
      description: 'Change the title or description of a video',
      async execute(ctx, input) {
        const videoId = idFrom(input, 'video_id')
        if (!videoId) return invalid('video_id is required')
        const title = text(input.title)
        const description = text(input.description)
        if (!title && !description) return invalid('title or description is required')
        const result = await graphRequest(ctx, videoId, 'POST', { ...(title ? { title } : {}), ...(description ? { description } : {}) })
        return result.error ? result : { data: { id: videoId, success: true } }
      },
    },
    delete_video: {
      name: 'Delete a Video',
      description: 'Delete a video from the Page',
      async execute(ctx, input) {
        const videoId = idFrom(input, 'video_id')
        if (!videoId) return invalid('video_id is required')
        const result = await graphRequest(ctx, videoId, 'DELETE', {})
        return result.error ? result : { data: { id: videoId, deleted: true } }
      },
    },
    list_photos: {
      name: 'List Photos',
      description: 'List photos the Page uploaded',
      async execute(ctx, input) {
        const pageId = pageIdFrom(ctx, input)
        if (!pageId) return invalid('page_id is required (or configure it on the credential)')
        const limit = clampPageSize(input.limit, { fallback: 25, max: 100 })
        return listOf(await graphRequest(ctx, `${pageId}/photos`, 'GET', { type: 'uploaded', fields: 'id,name,created_time,link,images', limit: String(limit) }), 'photos')
      },
    },
    get_photo: {
      name: 'Get a Photo',
      description: 'Read one photo by its ID',
      async execute(ctx, input) {
        const photoId = idFrom(input, 'photo_id')
        if (!photoId) return invalid('photo_id is required')
        const result = await graphRequest(ctx, photoId, 'GET', { fields: 'id,name,created_time,link,images' })
        return result.error ? result : { data: { photo: result.data } }
      },
    },
    upload_photo: {
      name: 'Upload a Photo',
      description: 'Publish a photo to the Page from a public HTTPS image URL',
      async execute(ctx, input) {
        const pageId = pageIdFrom(ctx, input)
        const url = httpsUrl(input.photo_url)
        if (!pageId) return invalid('page_id is required (or configure it on the credential)')
        if (!url) return invalid('photo_url must be a public HTTPS image URL')
        const caption = text(input.caption)
        const result = await graphRequest(ctx, `${pageId}/photos`, 'POST', { url, ...(caption ? { caption } : {}) })
        if (result.error) return result
        const body = result.data as Record<string, unknown>
        return { data: { id: body.id ?? null, post_id: body.post_id ?? null } }
      },
    },
    delete_photo: {
      name: 'Delete a Photo',
      description: 'Delete a photo from the Page',
      async execute(ctx, input) {
        const photoId = idFrom(input, 'photo_id')
        if (!photoId) return invalid('photo_id is required')
        const result = await graphRequest(ctx, photoId, 'DELETE', {})
        return result.error ? result : { data: { id: photoId, deleted: true } }
      },
    },
    get_comment: {
      name: 'Get a Comment',
      description: 'Read one comment by its ID',
      async execute(ctx, input) {
        const commentId = idFrom(input, 'comment_id')
        if (!commentId) return invalid('comment_id is required')
        const result = await graphRequest(ctx, commentId, 'GET', { fields: 'id,message,from,created_time,like_count,permalink_url' })
        return result.error ? result : { data: { comment: result.data } }
      },
    },
    create_comment: {
      name: 'Create a Comment',
      description: 'Comment on a post as the Page',
      async execute(ctx, input) {
        const postId = idFrom(input, 'post_id')
        const message = text(input.message)
        if (!postId) return invalid('post_id is required')
        if (!message) return invalid('message is required')
        if (message.length > 8000) return invalid('comment exceeds Facebook comment length limit')
        const result = await graphRequest(ctx, `${postId}/comments`, 'POST', { message })
        if (result.error) return result
        const body = result.data as Record<string, unknown>
        return { data: { id: body.id, comment: body } }
      },
    },
    edit_comment: {
      name: 'Edit a Comment',
      description: 'Change the text of a comment the Page wrote',
      async execute(ctx, input) {
        const commentId = idFrom(input, 'comment_id')
        const message = text(input.message)
        if (!commentId) return invalid('comment_id is required')
        if (!message) return invalid('message is required')
        if (message.length > 8000) return invalid('comment exceeds Facebook comment length limit')
        const result = await graphRequest(ctx, commentId, 'POST', { message })
        return result.error ? result : { data: { id: commentId, success: true } }
      },
    },
    delete_comment: {
      name: 'Delete a Comment',
      description: 'Delete a comment on a Page post',
      async execute(ctx, input) {
        const commentId = idFrom(input, 'comment_id')
        if (!commentId) return invalid('comment_id is required')
        const result = await graphRequest(ctx, commentId, 'DELETE', {})
        return result.error ? result : { data: { id: commentId, deleted: true } }
      },
    },
    update_page: {
      name: 'Update Page Details',
      description: 'Change the Page about text, description, phone, email or website',
      async execute(ctx, input) {
        const pageId = pageIdFrom(ctx, input)
        if (!pageId) return invalid('page_id is required (or configure it on the credential)')
        const fields: Record<string, string> = {}
        for (const key of ['about', 'description', 'phone', 'website'] as const) { const v = text(input[key]); if (v) fields[key] = v.slice(0, 1000) }
        const email = text(input.email)
        if (email) {
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return invalid('email must be a valid email address')
          fields.emails = JSON.stringify([email])
        }
        if (fields.website && !/^https?:\/\//i.test(fields.website)) return invalid('website must start with http:// or https://')
        if (!Object.keys(fields).length) return invalid('give at least one of about, description, phone, email or website')
        const result = await graphRequest(ctx, pageId, 'POST', fields)
        return result.error ? result : { data: { id: pageId, updated: Object.keys(fields).map(k => k === 'emails' ? 'email' : k) } }
      },
    },
    publish_reel: {
      name: 'Publish a Reel',
      description: 'Publish a Reel from a public HTTPS video URL (MP4, 9:16, 3 to 90 seconds)',
      async execute(ctx, input) {
        const pageId = pageIdFrom(ctx, input)
        const fileUrl = httpsUrl(input.file_url)
        if (!pageId) return invalid('page_id is required (or configure it on the credential)')
        if (!fileUrl) return invalid('file_url must be a public HTTPS video URL')
        const description = text(input.description)
        const token = tokenFrom(ctx)
        if (!token) return { data: null, error: 'Facebook Pages access token is required', code: 'AUTH_MISSING', retryable: false }
        const started = await graphRequest(ctx, `${pageId}/video_reels`, 'POST', { upload_phase: 'start' })
        if (started.error) return started
        const videoId = String((started.data as Record<string, unknown>).video_id ?? '')
        if (!GRAPH_ID.test(videoId)) return { data: null, error: 'Facebook did not return a Reel upload id', code: 'PROVIDER_BAD_RESPONSE', retryable: false }
        try {
          const upload = await fetchWithoutRedirects(`${RUPLOAD}/${encodeURIComponent(videoId)}`, {
            method: 'POST',
            headers: { Authorization: `OAuth ${token}`, file_url: fileUrl },
            signal: ctx.signal ?? AbortSignal.timeout(60000),
          })
          if (!upload.ok) {
            const body = await readBoundedJson<Record<string, unknown>>(upload).catch(() => ({} as Record<string, unknown>))
            const err = body.error && typeof body.error === 'object' ? (body.error as Record<string, unknown>).message : null
            return { data: null, error: typeof err === 'string' ? err : `Reel upload failed (${upload.status})`, ...providerStatusFields(upload.status, upload.headers.get('retry-after')) }
          }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Reel upload failed', code: 'PROVIDER_REQUEST_FAILED', retryable: false }
        }
        const finished = await graphRequest(ctx, `${pageId}/video_reels`, 'POST', { upload_phase: 'finish', video_id: videoId, video_state: 'PUBLISHED', ...(description ? { description } : {}) })
        return finished.error ? finished : { data: { video_id: videoId, published: true } }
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
