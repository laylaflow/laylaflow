// WordPress "new comment" trigger provider.
//
// Polls the site's own REST API (/wp-json/wp/v2/comments, approved comments) with the
// connector's username + Application Password. The first poll only records the newest
// comment id, so existing comments never fire. Comments written by the connected user
// are dropped by default (ignoreOwnComments !== false) so an auto-reply cannot answer
// its own reply.

import crypto from 'crypto'
import { fetchToPublicHost } from '@/services/connectors/http-client'
import { publicHttpsBaseUrl } from '@/services/connectors/host-safety'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const PAGE_SIZE = 100
const MAX_PAGES = 3

export interface WordPressCommentsCursor {
  lastId: number
  credentialFingerprint: string
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function str(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function num(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : 0
}

function htmlToText(value: unknown): string {
  return str(value, 20_000)
    .replace(/<br\s*\/?\s*>/gi, ' ')
    .replace(/<\/(p|div|li|blockquote)>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 10_000)
}

function readCursor(value: unknown): WordPressCommentsCursor | null {
  const raw = record(value)
  const lastId = num(raw.lastId)
  const credentialFingerprint = str(raw.credentialFingerprint, 64)
  if (!Number.isInteger(lastId) || lastId < 0 || !/^[a-f0-9]{64}$/.test(credentialFingerprint)) return null
  return { lastId, credentialFingerprint }
}

/**
 * Pick the comments newer than the cursor, oldest first. Own comments (author id equal to
 * ownUserId) are skipped unless ignoreOwnComments is false, but the cursor still moves past them.
 */
export function selectNewWordPressComments(
  items: unknown[],
  cursor: WordPressCommentsCursor,
  opts: { ownUserId: number | null; ignoreOwnComments: boolean },
): { events: { id: string; payload: Record<string, unknown>; cursor: WordPressCommentsCursor }[]; lastId: number } {
  const unique = new Map<number, Record<string, unknown>>()
  for (const raw of items) {
    const comment = record(raw)
    const id = num(comment.id)
    if (!Number.isInteger(id) || id <= cursor.lastId) continue
    unique.set(id, comment)
  }
  const ordered = [...unique.entries()].sort((a, b) => a[0] - b[0]).slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  let lastId = cursor.lastId
  const events: { id: string; payload: Record<string, unknown>; cursor: WordPressCommentsCursor }[] = []
  for (const [id, comment] of ordered) {
    lastId = id
    const author = num(comment.author)
    if (opts.ignoreOwnComments && opts.ownUserId !== null && author > 0 && author === opts.ownUserId) continue
    const text = htmlToText(record(comment.content).rendered)
    const createdAt = str(comment.date_gmt ? `${str(comment.date_gmt, 40)}Z` : comment.date, 40)
    events.push({
      id: String(id),
      payload: {
        id: String(id),
        platform: 'wordpress',
        kind: 'comment',
        direction: 'inbound',
        commentId: String(id),
        postId: String(num(comment.post)),
        parentId: String(num(comment.parent)),
        isReply: num(comment.parent) > 0,
        authorId: String(author),
        authorName: str(comment.author_name, 200),
        text,
        timestamp: createdAt,
        createdAt,
        url: str(comment.link, 2000),
        status: str(comment.status, 40),
      },
      cursor: { ...cursor, lastId: id },
    })
  }
  return { events, lastId }
}

export const wordpressEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, rawCursor): Promise<EventTriggerPollResult> {
    const auth = ctx.auth as Record<string, unknown>
    const site = publicHttpsBaseUrl(auth.baseUrl || auth.site || '')
    if (!site) throw new EventTriggerPollError('permanent', 'WordPress credential needs the site address, for example https://example.com')
    const username = String(auth.username || '')
    const password = String(auth.password || auth.apiKey || '')
    if (!username || !password) throw new EventTriggerPollError('auth', 'WordPress credential needs a username and an Application Password', 401)
    const authorization = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64')
    const credentialFingerprint = crypto.createHash('sha256').update(`${site}\n${username}`).digest('hex')

    const request = async (path: string): Promise<unknown> => {
      const response = await fetchToPublicHost(`${site}/wp-json/wp/v2${path}`, {
        method: 'GET',
        headers: { Authorization: authorization, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('WordPress', response, record(body))
      return body
    }
    const commentsPage = async (page: number, perPage: number): Promise<unknown[]> => {
      const body = await request(`/comments?orderby=id&order=desc&per_page=${perPage}&page=${page}`)
      if (!Array.isArray(body)) throw new EventTriggerPollError('permanent', 'WordPress returned an invalid comments response')
      return body
    }

    const current = rawCursor === null || rawCursor === undefined ? null : readCursor(rawCursor)
    if (rawCursor !== null && rawCursor !== undefined && !current) {
      throw new EventTriggerPollError('permanent', 'Stored WordPress comments cursor is unreadable; re-save the trigger to reset it')
    }

    if (!current || current.credentialFingerprint !== credentialFingerprint) {
      const latest = record((await commentsPage(1, 1))[0])
      return { events: [], nextCursor: { lastId: num(latest.id), credentialFingerprint } satisfies WordPressCommentsCursor }
    }

    const items: unknown[] = []
    for (let page = 1; page <= MAX_PAGES; page++) {
      let batch: unknown[]
      try {
        batch = await commentsPage(page, PAGE_SIZE)
      } catch (err) {
        // WordPress answers 400 rest_post_invalid_page_number past the last page.
        if (page > 1 && err instanceof EventTriggerPollError && err.status === 400) break
        throw err
      }
      items.push(...batch)
      if (batch.length < PAGE_SIZE) break
      const oldest = num(record(batch[batch.length - 1]).id)
      if (oldest <= current.lastId) break
    }

    const ignoreOwnComments = (config as Record<string, unknown>).ignoreOwnComments !== false
    const hasNew = items.some(item => num(record(item).id) > current.lastId)
    let ownUserId: number | null = null
    if (hasNew && ignoreOwnComments) {
      const me = record(await request('/users/me?context=edit'))
      ownUserId = num(me.id) || null
    }
    const { events, lastId } = selectNewWordPressComments(items, current, { ownUserId, ignoreOwnComments })
    return { events, nextCursor: { ...current, lastId } }
  },
}
