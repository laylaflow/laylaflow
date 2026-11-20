// Vercel "new deployment" event trigger provider.
//
// GET /v6/deployments?projectIdOrName={projectId}&limit=N&order=desc
// returns deployments newest-first. We use the deployment id (random
// string) as the cursor; we sort by createdAt desc and stop at the
// cursor's id.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the project's existing deployments.
//
// Payload: deployment id, url, state, target, createdAt, readyAt, projectId.
// Never carries the Vercel access token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const VERCEL_BASE = 'https://api.vercel.com'

export interface VercelTriggerConfig {
  projectId: string
  teamId?: string
  target?: string // 'production' | 'preview'
}

export interface VercelCursor {
  lastId: string
}

/** Parse a Vercel deployments-list response against the cursor. Exported for tests. */
export function parseVercelDeploymentsResponse(
  body: unknown,
  cursor: VercelCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).deployments : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; deployment: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const deployment = raw as Record<string, unknown>
    const id = typeof deployment.uid === 'string' ? deployment.uid : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    candidates.push({ id, deployment })
  }
  // Vercel returns newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const deployment = candidate.deployment
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        uid: candidate.id,
        url: typeof deployment.url === 'string' ? deployment.url : '',
        state: typeof deployment.state === 'string' ? deployment.state : '',
        readyState: typeof deployment.readyState === 'string' ? deployment.readyState : '',
        target: typeof deployment.target === 'string' ? deployment.target : '',
        createdAt: typeof deployment.createdAt === 'number' ? deployment.createdAt : null,
        ready: typeof deployment.ready === 'number' ? deployment.ready : null,
        projectId: typeof deployment.projectId === 'string' ? deployment.projectId : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const vercelEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Vercel credential has no access token', 401)
    const projectId = typeof config.projectId === 'string' ? config.projectId.trim() : ''
    if (!projectId) throw new EventTriggerPollError('permanent', 'Vercel trigger needs a projectId (the Vercel project ID or name)')

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const params = new URLSearchParams({
      limit: String(EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2),
      projectIdOrName: projectId,
    })
    if (typeof config.teamId === 'string' && config.teamId.trim()) params.set('teamId', config.teamId.trim())
    if (typeof config.target === 'string' && config.target.trim()) params.set('target', config.target.trim())
    const response = await fetchWithoutRedirects(`${VERCEL_BASE}/v6/deployments?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Vercel', response, body, { notFoundIsPermanent: true })
    const { events } = parseVercelDeploymentsResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
