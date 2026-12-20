// Dropbox "new or updated file" event trigger provider.
//
// Dropbox gives a real change feed: POST /2/files/list_folder/get_latest_cursor marks "now" for a folder (and
// everything under it), and POST /2/files/list_folder/continue returns exactly what was added or changed since that
// cursor. Dropbox does not say whether an entry is new or edited, so this trigger fires for both, once per file
// version (event id = file id + revision); the payload has `rev`, `serverModified` and `clientModified` for filtering.
//
// Config: `path` is the folder to watch ("" or empty = the whole Dropbox, otherwise "/Clients/Invoices"). Subfolders
// are included. Folder entries and deletions are ignored.
//
// Cursor: { cursor, seen }. Dropbox's cursor can only move past a whole page, so when more than 25 changes arrive at
// once the cursor stays where it was, `seen` remembers the file versions already delivered, and the next poll
// delivers the rest. If Dropbox says the cursor is no longer valid (it resets them occasionally) the trigger takes a
// fresh baseline; changes made during that gap are not delivered.
//
// The access token is minted by the poller from the customer's own Dropbox app credentials (see ../self-managed-token.ts).

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'
import { str } from './window-cursor'

const API = 'https://api.dropboxapi.com/2/files'
const MAX_PAGES = 5
const MAX_SEEN = 500

export interface DropboxCursor { cursor: string; seen: string[] }

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {})

export function parseDropboxCursor(raw: unknown): DropboxCursor | null {
  const data = record(raw)
  if (typeof data.cursor !== 'string' || !data.cursor) return null
  return { cursor: data.cursor, seen: Array.isArray(data.seen) ? data.seen.filter((item): item is string => typeof item === 'string').slice(-MAX_SEEN) : [] }
}

/** "" for the whole Dropbox, otherwise a path with a leading slash and no trailing one. */
export function dropboxFolderPath(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw || raw === '/') return ''
  return `/${raw.replace(/^\/+/, '').replace(/\/+$/, '')}`
}

interface DropboxFile { key: string; at: number; payload: Record<string, unknown> }

/** File versions in a list_folder/continue response entries list. Exported for tests. */
export function parseDropboxEntries(entries: unknown): DropboxFile[] {
  const out = new Map<string, DropboxFile>()
  for (const raw of Array.isArray(entries) ? entries : []) {
    const entry = record(raw)
    if (entry['.tag'] !== 'file' || typeof entry.id !== 'string' || !entry.id) continue
    const rev = str(entry.rev)
    const key = `${entry.id}:${rev}`
    const modified = Date.parse(String(entry.server_modified || ''))
    out.set(key, {
      key, at: Number.isFinite(modified) ? modified : 0,
      payload: {
        id: entry.id, name: str(entry.name), pathDisplay: str(entry.path_display), size: typeof entry.size === 'number' ? entry.size : null,
        rev, serverModified: str(entry.server_modified), clientModified: str(entry.client_modified), contentHash: str(entry.content_hash),
      },
    })
  }
  return [...out.values()].sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1))
}

async function call(token: string, endpoint: string, body: Record<string, unknown>, signal: AbortSignal | undefined): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; summary: string }> {
  const response = await fetchWithoutRedirects(`${API}/${endpoint}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(30_000),
  })
  const data = await readBoundedJson<unknown>(response)
  if (response.status === 409) return { ok: false, summary: String(record(data).error_summary || 'conflict') }
  throwForProviderStatus('Dropbox', response, data)
  return { ok: true, data: record(data) }
}

async function baseline(token: string, path: string, signal: AbortSignal | undefined): Promise<DropboxCursor> {
  const result = await call(token, 'list_folder/get_latest_cursor', { path, recursive: true, include_deleted: false, include_non_downloadable_files: true }, signal)
  if (!result.ok) {
    if (/^path\/(not_found|not_folder)/.test(result.summary)) throw new EventTriggerPollError('permanent', `Dropbox folder "${path || '/'}" was not found. Check the folder path on this trigger.`)
    throw new EventTriggerPollError('permanent', `Dropbox refused the folder: ${result.summary}`)
  }
  const cursor = result.data.cursor
  if (typeof cursor !== 'string' || !cursor) throw new EventTriggerPollError('server', 'Dropbox did not return a cursor')
  return { cursor, seen: [] }
}

export const dropboxEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Dropbox credential has no access token', 401)
    const path = dropboxFolderPath(config.path)
    const state = cursor === null || cursor === undefined ? null : parseDropboxCursor(cursor)
    if (!state) return { events: [], nextCursor: await baseline(token, path, ctx.signal) }

    let next = state.cursor
    const entries: unknown[] = []
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await call(token, 'list_folder/continue', { cursor: next }, ctx.signal)
      if (!result.ok) {
        // Dropbox invalidated the cursor: start over from now.
        if (/^reset/.test(result.summary)) return { events: [], nextCursor: await baseline(token, path, ctx.signal) }
        throw new EventTriggerPollError('permanent', `Dropbox refused the change feed: ${result.summary}`)
      }
      if (Array.isArray(result.data.entries)) entries.push(...result.data.entries)
      if (typeof result.data.cursor === 'string' && result.data.cursor) next = result.data.cursor
      if (result.data.has_more !== true) break
      if (page === MAX_PAGES - 1) {
        // Still more to read: stay where we are this time rather than skip changes we did not look at.
        return { events: [], nextCursor: state }
      }
    }

    const known = new Set(state.seen)
    const fresh = parseDropboxEntries(entries).filter(file => !known.has(file.key))
    const batch = fresh.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
    if (batch.length === 0) return { events: [], nextCursor: { cursor: next, seen: [] } }
    const complete = batch.length === fresh.length
    let seen = state.seen
    return {
      events: batch.map((file, index) => {
        seen = [...seen, file.key].slice(-MAX_SEEN)
        const last = index === batch.length - 1
        return { id: file.key, payload: file.payload, cursor: last && complete ? { cursor: next, seen: [] } : { cursor: state.cursor, seen } }
      }),
      nextCursor: complete ? { cursor: next, seen: [] } : { cursor: state.cursor, seen },
    }
  },
}
