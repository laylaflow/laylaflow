// Facebook Pages "watch" event trigger provider: new post, new video, new photo, or new comment.
//
// Which one is chosen by config.watch (posts | videos | photos | comments). Each poll lists the newest
// items from the Graph API and delivers the ones newer than the cursor. Comments are read from the
// Page's 10 most recent posts, because Graph has no "comments since" feed.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call. A new trigger never replays
// what is already on the Page. Payload never carries the access token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'
import { GRAPH_VERSION } from '@/services/meta-oauth'

const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`
const ITEMS_PER_POLL = 25
const POSTS_SCANNED_FOR_COMMENTS = 10
const COMMENTS_PER_POST = 50

export const FACEBOOK_WATCH_KINDS = ['posts', 'videos', 'photos', 'comments'] as const
export type FacebookWatchKind = typeof FACEBOOK_WATCH_KINDS[number]

export function readWatchKind(config: Record<string, unknown>): FacebookWatchKind {
  return (FACEBOOK_WATCH_KINDS as readonly string[]).includes(String(config.watch)) ? (config.watch as FacebookWatchKind) : 'posts'
}

/**
 * The Page's own comments (its replies, including the ones an automation posts) are skipped for a
 * comments trigger unless the trigger is explicitly set to keep them. Without this, an auto-reply
 * flow can answer its own reply forever.
 */
export function dropOwnComments(items: FacebookItem[], pageId: string, config: Record<string, unknown>): FacebookItem[] {
  if (config.ignoreOwnComments === false) return items
  return items.filter(item => item.kind !== 'comments' || item.fromId !== pageId)
}

export interface FacebookCursor { lastTimestamp: string; seenAtLast: string[] }

export interface FacebookItem {
  id: string
  kind: string
  text: string
  createdTime: string
  url: string
  /** The post a comment belongs to; empty for everything else. */
  postId: string
  fromName: string
  fromId: string
}

/** Graph writes times as 2026-11-27T10:00:00+0000; make that a form every JS engine parses. */
export function facebookTimeMs(value: string): number {
  return Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'))
}

/** Items newer than the cursor, oldest first. Exported for tests. */
export function selectNewFacebookItems(items: FacebookItem[], cursor: FacebookCursor): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const lastMs = cursor.lastTimestamp ? facebookTimeMs(cursor.lastTimestamp) : NaN
  const seenAtLast = new Set(cursor.seenAtLast)
  const unique = new Map<string, FacebookItem>()
  for (const item of items) {
    const ms = facebookTimeMs(item.createdTime)
    if (!item.id || !Number.isFinite(ms)) continue
    if (Number.isFinite(lastMs) && (ms < lastMs || (ms === lastMs && seenAtLast.has(item.id)))) continue
    unique.set(item.id, item)
  }
  const ordered = [...unique.values()].sort((a, b) => facebookTimeMs(a.createdTime) - facebookTimeMs(b.createdTime) || a.id.localeCompare(b.id)).slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  let position: FacebookCursor = { lastTimestamp: cursor.lastTimestamp, seenAtLast: [...cursor.seenAtLast] }
  const events = ordered.map(item => {
    position = facebookTimeMs(item.createdTime) === facebookTimeMs(position.lastTimestamp)
      ? { lastTimestamp: position.lastTimestamp, seenAtLast: [...position.seenAtLast, item.id] }
      : { lastTimestamp: item.createdTime, seenAtLast: [item.id] }
    return {
      id: item.id,
      payload: { id: item.id, kind: item.kind, text: item.text, createdTime: item.createdTime, url: item.url, postId: item.postId, fromName: item.fromName, fromId: item.fromId },
      cursor: position,
    }
  })
  return { events }
}

function readCursor(value: unknown): FacebookCursor {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    lastTimestamp: typeof raw.lastTimestamp === 'string' ? raw.lastTimestamp : '',
    seenAtLast: Array.isArray(raw.seenAtLast) ? raw.seenAtLast.filter((id): id is string => typeof id === 'string').slice(-200) : [],
  }
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

export const facebookPagesEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const auth = ctx.auth as Record<string, unknown>
    const token = String(auth.accessToken || auth.access_token || auth.apiKey || auth.token || '')
    const pageId = String(auth.pageId || auth.page_id || '').trim()
    if (!token) throw new EventTriggerPollError('auth', 'Facebook Pages credential has no access token', 401)
    if (!/^\d{5,30}$/.test(pageId)) throw new EventTriggerPollError('permanent', 'Facebook Pages credential has no page_id (the Page id)', 400)

    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastTimestamp: new Date().toISOString(), seenAtLast: [] } satisfies FacebookCursor }
    }
    const current = readCursor(cursor)
    const kind = readWatchKind(config)

    const get = async (path: string, params: Record<string, string>) => {
      const url = `${GRAPH}/${path.split('/').map(encodeURIComponent).join('/')}?${new URLSearchParams(params).toString()}`
      const response = await fetchWithoutRedirects(url, {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<Record<string, unknown>>(response)
      throwForProviderStatus('Facebook', response, body)
      return Array.isArray(body.data) ? (body.data as Record<string, unknown>[]) : []
    }

    const items: FacebookItem[] = []
    if (kind === 'comments') {
      for (const post of await get(`${pageId}/posts`, { fields: 'id,permalink_url', limit: String(POSTS_SCANNED_FOR_COMMENTS) })) {
        const postId = str(post.id)
        if (!postId) continue
        for (const raw of await get(`${postId}/comments`, { fields: 'id,message,from,created_time,permalink_url', limit: String(COMMENTS_PER_POST) })) {
          const from = raw.from && typeof raw.from === 'object' ? (raw.from as Record<string, unknown>) : {}
          items.push({ id: str(raw.id), kind, text: str(raw.message), createdTime: str(raw.created_time), url: str(raw.permalink_url) || str(post.permalink_url), postId, fromName: str(from.name), fromId: str(from.id) })
        }
      }
    } else {
      const spec = {
        posts: { path: `${pageId}/posts`, fields: 'id,message,created_time,permalink_url', extra: {} as Record<string, string> },
        videos: { path: `${pageId}/videos`, fields: 'id,title,description,created_time,permalink_url', extra: {} as Record<string, string> },
        photos: { path: `${pageId}/photos`, fields: 'id,name,created_time,link', extra: { type: 'uploaded' } },
      }[kind]
      for (const raw of await get(spec.path, { fields: spec.fields, limit: String(ITEMS_PER_POLL), ...spec.extra })) {
        const text = kind === 'videos' ? [str(raw.title), str(raw.description)].filter(Boolean).join('\n') : str(raw.message) || str(raw.name)
        items.push({ id: str(raw.id), kind, text, createdTime: str(raw.created_time), url: str(raw.permalink_url) || str(raw.link), postId: '', fromName: '', fromId: '' })
      }
    }
    const { events } = selectNewFacebookItems(dropOwnComments(items, pageId, config), current)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : current }
  },
}
