// Google Drive "new file" event trigger provider.
//
// GET /drive/v3/files?q=createdTime > '{time}' and trashed = false [and '{folder}' in parents]&orderBy=createdTime
// returns files created after the cursor, oldest first. The cursor is the creation time of the last delivered file.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.
// Payload: file id, name, type, size, creation and modification time, link. File contents are never downloaded.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const FOLDER_ID = /^[A-Za-z0-9_-]{5,100}$/
const FIELDS = 'files(id,name,mimeType,size,createdTime,modifiedTime,webViewLink,parents)'

export interface DriveCursor { createdAfter: string }

export function validateDriveConfig(config: Record<string, unknown>): string[] {
  const folderId = typeof config.folderId === 'string' ? config.folderId.trim() : ''
  return folderId && !FOLDER_ID.test(folderId) ? ['Google Drive trigger: the folder ID looks wrong. Leave it empty to watch every folder.'] : []
}

export function buildDriveQuery(createdAfter: string, folderId: string): string {
  const parts = [`createdTime > '${createdAfter}'`, 'trashed = false', "mimeType != 'application/vnd.google-apps.folder'"]
  if (folderId) parts.push(`'${folderId}' in parents`)
  return parts.join(' and ')
}

/** New files after the cursor, oldest first. Exported for tests. */
export function parseDriveFiles(body: unknown, cursor: DriveCursor): { id: string; payload: Record<string, unknown>; cursor: unknown }[] {
  const files = body && typeof body === 'object' && Array.isArray((body as { files?: unknown }).files) ? (body as { files: Record<string, unknown>[] }).files : []
  return files
    .filter(file => file && typeof file.id === 'string' && typeof file.createdTime === 'string' && (file.createdTime as string) > cursor.createdAfter)
    .sort((a, b) => ((a.createdTime as string) < (b.createdTime as string) ? -1 : (a.createdTime as string) > (b.createdTime as string) ? 1 : 0))
    .slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
    .map(file => ({
      id: file.id as string,
      payload: {
        id: file.id,
        name: typeof file.name === 'string' ? file.name : '',
        mimeType: typeof file.mimeType === 'string' ? file.mimeType : '',
        size: typeof file.size === 'string' ? Number(file.size) || 0 : 0,
        createdTime: file.createdTime,
        modifiedTime: typeof file.modifiedTime === 'string' ? file.modifiedTime : '',
        webViewLink: typeof file.webViewLink === 'string' ? file.webViewLink : '',
        folderId: Array.isArray(file.parents) && typeof file.parents[0] === 'string' ? file.parents[0] : '',
      },
      cursor: { createdAfter: file.createdTime as string },
    }))
}

export const googleDriveEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Google Drive credential has no access token', 401)
    const problems = validateDriveConfig(config)
    if (problems.length > 0) throw new EventTriggerPollError('permanent', problems[0])
    const folderId = typeof config.folderId === 'string' ? config.folderId.trim() : ''

    if (cursor === null || cursor === undefined) return { events: [], nextCursor: { createdAfter: new Date().toISOString() } }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { createdAfter?: unknown }) : {}
    const state: DriveCursor = { createdAfter: typeof parsed.createdAfter === 'string' ? parsed.createdAfter : new Date().toISOString() }
    const params = new URLSearchParams({ q: buildDriveQuery(state.createdAfter, folderId), orderBy: 'createdTime', pageSize: String(EVENT_TRIGGER_MAX_EVENTS_PER_POLL), fields: FIELDS, supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' })
    const response = await fetchWithoutRedirects(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Google Drive', response, body)
    const events = parseDriveFiles(body, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
