import { fetchWithoutRedirects } from './http-client'
import type { ConnectorContext, ConnectorOperation, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'
import { readBoundedJson } from '@/services/http-utils'

/**
 * The rest of the Instagram operations (publishing in one step, comments, stories, mentions, insights, messages).
 * Kept apart from instagram.ts so each file stays readable. Instagram stays its own app: nothing here touches
 * Facebook Pages. Every call sends the token in the Authorization header, never in the URL.
 */
const GRAPH = 'https://graph.facebook.com/v21.0'
const GRAPH_ID = /^[0-9_]{5,60}$/

/** How long to wait for Instagram to process a video before publishing it. Mutable so tests do not sleep. */
export const CONTAINER_POLL = { intervalMs: 4000, attempts: 20 }

type Params = Record<string, string>
type Verb = 'GET' | 'POST' | 'DELETE'

function auth(ctx: ConnectorContext): { token: string; accountId: string } {
  const a = ctx.auth as Record<string, unknown>
  return {
    token: String(a.accessToken || a.access_token || a.apiKey || a.token || ''),
    accountId: String(a.instagramAccountId || a.instagram_account_id || ''),
  }
}

const bad = (error: string): ConnectorResponse => ({ data: null, error, code: 'INVALID_INPUT', retryable: false })
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const httpsUrl = (value: unknown): string | null => { const u = text(value); return /^https:\/\//i.test(u) && u.length <= 2048 ? u : null }
const idFrom = (input: Record<string, unknown>, key: string): string | null => { const v = String(input[key] ?? '').trim(); return GRAPH_ID.test(v) ? v : null }

async function call(ctx: ConnectorContext, path: string, verb: Verb, params: Params = {}, json?: Record<string, unknown>): Promise<ConnectorResponse> {
  const { token } = auth(ctx)
  if (!token) return { data: null, error: 'Instagram (Meta Graph API) access token is required', code: 'AUTH_MISSING', retryable: false }
  const url = `${GRAPH}/${path.split('/').map(encodeURIComponent).join('/')}`
  const headers: Record<string, string> = { Accept: 'application/json', Authorization: `Bearer ${token}` }
  let target = url
  let body: string | undefined
  if (verb === 'GET') target = `${url}?${new URLSearchParams(params).toString()}`
  else if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json) }
  else { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(verb === 'DELETE' ? { ...params, method: 'delete' } : params).toString() }
  try {
    const response = await fetchWithoutRedirects(target, { method: verb === 'GET' ? 'GET' : 'POST', headers, ...(body !== undefined ? { body } : {}), signal: ctx.signal ?? AbortSignal.timeout(30000) })
    const data = await readBoundedJson<Record<string, unknown>>(response)
    if (!response.ok) {
      const message = data.error && typeof data.error === 'object' ? (data.error as Record<string, unknown>).message : null
      return { data: null, error: typeof message === 'string' ? message : `Instagram API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
    }
    return { data }
  } catch (error) {
    return { data: null, error: error instanceof Error ? error.message : 'Instagram request failed', code: 'PROVIDER_REQUEST_FAILED', retryable: false }
  }
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** Videos, Reels and Stories are processed by Instagram first; publishing before FINISHED fails. */
async function waitUntilReady(ctx: ConnectorContext, containerId: string): Promise<ConnectorResponse | null> {
  for (let attempt = 0; attempt < CONTAINER_POLL.attempts; attempt++) {
    const status = await call(ctx, containerId, 'GET', { fields: 'status_code' })
    if (status.error) return status
    const code = String((status.data as Record<string, unknown>).status_code ?? '')
    if (code === 'FINISHED') return null
    if (code === 'ERROR' || code === 'EXPIRED') return { data: null, error: `Instagram could not process the media (${code}). Check the file is a supported format and size.`, code: 'PROVIDER_REJECTED', retryable: false }
    await sleep(CONTAINER_POLL.intervalMs)
  }
  return { data: null, error: 'Instagram is still processing the media. Try again in a few minutes.', code: 'PROVIDER_PROCESSING', retryable: true }
}

async function publishContainer(ctx: ConnectorContext, containerId: string, wait: boolean): Promise<ConnectorResponse> {
  const { accountId } = auth(ctx)
  if (wait) { const failed = await waitUntilReady(ctx, containerId); if (failed) return failed }
  const published = await call(ctx, `${accountId}/media_publish`, 'POST', { creation_id: containerId })
  if (published.error) return published
  const id = (published.data as Record<string, unknown>).id
  return typeof id === 'string' && id ? { data: { id, published: true } } : { data: null, error: 'Instagram did not return the published media ID', code: 'PROVIDER_INVALID_RESPONSE', retryable: false }
}

async function createContainer(ctx: ConnectorContext, params: Params): Promise<{ id: string } | { error: ConnectorResponse }> {
  const { accountId } = auth(ctx)
  const created = await call(ctx, `${accountId}/media`, 'POST', params)
  if (created.error) return { error: created }
  const id = (created.data as Record<string, unknown>).id
  return typeof id === 'string' && id ? { id } : { error: { data: null, error: 'Instagram did not return a media container ID', code: 'PROVIDER_INVALID_RESPONSE', retryable: false } }
}

const needsAccount = (ctx: ConnectorContext): ConnectorResponse | null => (auth(ctx).accountId ? null : bad('instagram_account_id is required'))
const captionOf = (input: Record<string, unknown>): { caption: string } | ConnectorResponse => {
  const caption = typeof input.caption === 'string' ? input.caption : ''
  return caption.length > 2200 ? bad('Instagram caption exceeds 2200 characters') : { caption }
}
const isError = (value: unknown): value is ConnectorResponse => typeof value === 'object' && value !== null && 'data' in value

type Operation = ConnectorOperation

export const instagramExtendedOperations: Record<string, Operation> = {
  publish_photo: {
    name: 'Publish a Photo',
    description: 'Publish a photo post from a public HTTPS image URL (JPEG)',
    async execute(ctx, input) {
      const missing = needsAccount(ctx); if (missing) return missing
      const url = httpsUrl(input.image_url); if (!url) return bad('image_url must be a public HTTPS URL')
      const cap = captionOf(input); if (isError(cap)) return cap
      const container = await createContainer(ctx, { image_url: url, ...(cap.caption ? { caption: cap.caption } : {}) })
      return 'error' in container ? container.error : publishContainer(ctx, container.id, false)
    },
  },
  publish_reel: {
    name: 'Publish a Reel',
    description: 'Publish a Reel from a public HTTPS video URL (MP4/MOV, 3 to 90 seconds, 9:16)',
    async execute(ctx, input) {
      const missing = needsAccount(ctx); if (missing) return missing
      const url = httpsUrl(input.video_url); if (!url) return bad('video_url must be a public HTTPS URL')
      const cap = captionOf(input); if (isError(cap)) return cap
      const shareToFeed = String(input.share_to_feed ?? 'true') !== 'false'
      const container = await createContainer(ctx, { media_type: 'REELS', video_url: url, share_to_feed: String(shareToFeed), ...(cap.caption ? { caption: cap.caption } : {}) })
      return 'error' in container ? container.error : publishContainer(ctx, container.id, true)
    },
  },
  publish_story: {
    name: 'Publish a Story',
    description: 'Publish a Story from a public HTTPS image or video URL (disappears after 24 hours)',
    async execute(ctx, input) {
      const missing = needsAccount(ctx); if (missing) return missing
      const image = httpsUrl(input.image_url); const video = httpsUrl(input.video_url)
      if (!image && !video) return bad('give an image_url or a video_url (public HTTPS)')
      if (image && video) return bad('give either image_url or video_url, not both')
      const container = await createContainer(ctx, { media_type: 'STORIES', ...(image ? { image_url: image } : { video_url: video! }) })
      return 'error' in container ? container.error : publishContainer(ctx, container.id, Boolean(video))
    },
  },
  publish_carousel: {
    name: 'Publish a Carousel',
    description: 'Publish a swipeable post of 2 to 10 photos from public HTTPS image URLs',
    async execute(ctx, input) {
      const missing = needsAccount(ctx); if (missing) return missing
      const urls = (Array.isArray(input.image_urls) ? input.image_urls : String(input.image_urls ?? '').split(/[\n,]+/)).map(httpsUrl).filter((u): u is string => !!u)
      if (urls.length < 2 || urls.length > 10) return bad('image_urls needs 2 to 10 public HTTPS image URLs')
      const cap = captionOf(input); if (isError(cap)) return cap
      const children: string[] = []
      for (const url of urls) {
        const child = await createContainer(ctx, { image_url: url, is_carousel_item: 'true' })
        if ('error' in child) return child.error
        children.push(child.id)
      }
      const parent = await createContainer(ctx, { media_type: 'CAROUSEL', children: children.join(','), ...(cap.caption ? { caption: cap.caption } : {}) })
      return 'error' in parent ? parent.error : publishContainer(ctx, parent.id, false)
    },
  },
  get_publishing_limit: {
    name: 'Get Publishing Limit',
    description: 'Check how many posts the account can still publish in the current 24 hours',
    async execute(ctx) {
      const missing = needsAccount(ctx); if (missing) return missing
      const result = await call(ctx, `${auth(ctx).accountId}/content_publishing_limit`, 'GET', { fields: 'quota_usage,config' })
      return result.error ? result : { data: { limit: (((result.data as Record<string, unknown>).data as unknown[]) ?? [])[0] ?? null } }
    },
  },
  get_comment: {
    name: 'Get a Comment',
    description: 'Read one comment by its ID',
    async execute(ctx, input) {
      const id = idFrom(input, 'comment_id'); if (!id) return bad('comment_id is required')
      const result = await call(ctx, id, 'GET', { fields: 'id,text,timestamp,username,like_count,hidden,media{id}' })
      return result.error ? result : { data: { comment: result.data } }
    },
  },
  list_replies: {
    name: 'List Comment Replies',
    description: 'List the replies under a comment',
    async execute(ctx, input) {
      const id = idFrom(input, 'comment_id'); if (!id) return bad('comment_id is required')
      const result = await call(ctx, `${id}/replies`, 'GET', { fields: 'id,text,timestamp,username,like_count,hidden', limit: String(clampPageSize(input.limit, { fallback: 25, max: 100 })) })
      return result.error ? result : { data: { replies: (result.data as Record<string, unknown>).data ?? [] } }
    },
  },
  create_comment: {
    name: 'Create a Comment',
    description: 'Comment on one of your posts',
    async execute(ctx, input) {
      const id = idFrom(input, 'media_id'); const message = text(input.message)
      if (!id) return bad('media_id is required')
      if (!message || message.length > 2200) return bad('message is required and must be no longer than 2200 characters')
      const result = await call(ctx, `${id}/comments`, 'POST', { message })
      return result.error ? result : { data: { id: (result.data as Record<string, unknown>).id ?? null } }
    },
  },
  hide_comment: {
    name: 'Hide a Comment',
    description: 'Hide a comment from public view (the author still sees it)',
    async execute(ctx, input) {
      const id = idFrom(input, 'comment_id'); if (!id) return bad('comment_id is required')
      const result = await call(ctx, id, 'POST', { hide: 'true' })
      return result.error ? result : { data: { id, hidden: true } }
    },
  },
  unhide_comment: {
    name: 'Unhide a Comment',
    description: 'Show a previously hidden comment again',
    async execute(ctx, input) {
      const id = idFrom(input, 'comment_id'); if (!id) return bad('comment_id is required')
      const result = await call(ctx, id, 'POST', { hide: 'false' })
      return result.error ? result : { data: { id, hidden: false } }
    },
  },
  delete_comment: {
    name: 'Delete a Comment',
    description: 'Delete a comment on your post',
    async execute(ctx, input) {
      const id = idFrom(input, 'comment_id'); if (!id) return bad('comment_id is required')
      const result = await call(ctx, id, 'DELETE')
      return result.error ? result : { data: { id, deleted: true } }
    },
  },
  set_comments_enabled: {
    name: 'Turn Comments On or Off',
    description: 'Allow or block new comments on one of your posts',
    async execute(ctx, input) {
      const id = idFrom(input, 'media_id'); if (!id) return bad('media_id is required')
      const enabled = String(input.enabled ?? '').toLowerCase()
      if (enabled !== 'true' && enabled !== 'false') return bad('enabled must be true or false')
      const result = await call(ctx, id, 'POST', { comment_enabled: enabled })
      return result.error ? result : { data: { id, comments_enabled: enabled === 'true' } }
    },
  },
  list_stories: {
    name: 'List Stories',
    description: 'List your Stories that are live right now',
    async execute(ctx, input) {
      const missing = needsAccount(ctx); if (missing) return missing
      const result = await call(ctx, `${auth(ctx).accountId}/stories`, 'GET', { fields: 'id,media_type,media_url,permalink,timestamp', limit: String(clampPageSize(input.limit, { fallback: 25, max: 100 })) })
      return result.error ? result : { data: { stories: (result.data as Record<string, unknown>).data ?? [] } }
    },
  },
  list_mentions: {
    name: 'List Posts You Are Tagged In',
    description: 'List posts by other people that tag your account',
    async execute(ctx, input) {
      const missing = needsAccount(ctx); if (missing) return missing
      const result = await call(ctx, `${auth(ctx).accountId}/tags`, 'GET', { fields: 'id,caption,media_type,permalink,timestamp,username', limit: String(clampPageSize(input.limit, { fallback: 25, max: 100 })) })
      return result.error ? result : { data: { mentions: (result.data as Record<string, unknown>).data ?? [] } }
    },
  },
  get_media_insights: {
    name: 'Get Post Insights',
    description: 'Reach, likes, comments, shares and saves for one post (comma-separated metric names optional)',
    async execute(ctx, input) {
      const id = idFrom(input, 'media_id'); if (!id) return bad('media_id is required')
      const metrics = text(input.metrics) || 'reach,likes,comments,shares,saved,total_interactions'
      if (!/^[a-z_]+(,[a-z_]+)*$/.test(metrics) || metrics.length > 200) return bad('metrics must be comma-separated metric names such as reach,likes')
      const result = await call(ctx, `${id}/insights`, 'GET', { metric: metrics })
      if (result.error) return result
      const values: Record<string, unknown> = {}
      for (const row of ((result.data as Record<string, unknown>).data as Record<string, unknown>[]) ?? []) {
        const first = Array.isArray(row.values) ? (row.values[0] as Record<string, unknown> | undefined) : undefined
        if (typeof row.name === 'string') values[row.name] = first?.value ?? null
      }
      return { data: { media_id: id, insights: values } }
    },
  },
  get_account_insights: {
    name: 'Get Account Insights',
    description: 'Account reach and other daily metrics (comma-separated metric names optional)',
    async execute(ctx, input) {
      const missing = needsAccount(ctx); if (missing) return missing
      const metrics = text(input.metrics) || 'reach'
      if (!/^[a-z_]+(,[a-z_]+)*$/.test(metrics) || metrics.length > 200) return bad('metrics must be comma-separated metric names such as reach,follower_count')
      const result = await call(ctx, `${auth(ctx).accountId}/insights`, 'GET', { metric: metrics, period: 'day' })
      if (result.error) return result
      return { data: { insights: (result.data as Record<string, unknown>).data ?? [] } }
    },
  },
  send_private_reply: {
    name: 'Send a Private Reply',
    description: 'Send one direct message to the person who wrote a comment (must be within 7 days of the comment)',
    async execute(ctx, input) {
      const missing = needsAccount(ctx); if (missing) return missing
      const commentId = idFrom(input, 'comment_id'); const message = text(input.text)
      if (!commentId) return bad('comment_id is required')
      if (!message || message.length > 1000) return bad('text is required and must be no longer than 1000 characters')
      const result = await call(ctx, `${auth(ctx).accountId}/messages`, 'POST', {}, { recipient: { comment_id: commentId }, message: { text: message } })
      if (result.error) return result
      const body = result.data as Record<string, unknown>
      return { data: { recipient_id: body.recipient_id ?? null, message_id: body.message_id ?? null } }
    },
  },
  send_message: {
    name: 'Send a Direct Message',
    description: 'Reply to a person in Instagram Direct, inside the 24-hour window after they last messaged you',
    async execute(ctx, input) {
      const missing = needsAccount(ctx); if (missing) return missing
      const recipient = idFrom(input, 'recipient_id'); const message = text(input.text)
      if (!recipient) return bad('recipient_id must be the sender id (IGSID) from the incoming message')
      if (!message || message.length > 1000) return bad('text is required and must be no longer than 1000 characters')
      const result = await call(ctx, `${auth(ctx).accountId}/messages`, 'POST', {}, { recipient: { id: recipient }, message: { text: message } })
      if (result.error) return result
      const body = result.data as Record<string, unknown>
      return { data: { recipient_id: body.recipient_id ?? recipient, message_id: body.message_id ?? null } }
    },
  },
}
