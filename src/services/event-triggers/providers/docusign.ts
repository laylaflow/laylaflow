// DocuSign "new envelope" event trigger provider.
//
// DocuSign's Connect webhook is the gold-standard delivery, but for
// long-poll fallback we list envelopes via the REST API ordered by
// last_modified desc and use the envelope id (uuid, sortable
// lexicographically) as the cursor. New envelopes get higher ids
// (DocuSign uses GUID-style ids that sort by creation order within a
// short window).
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the account's existing envelopes.
//
// Payload: envelope id, status, subject, senderUserName, sentDate.
// Never carries the DocuSign OAuth access token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const DOCUSIGN_DEFAULT_BASE = 'https://www.docusign.net/restapi/v2.1'

async function resolveBase(ctx: { auth: Record<string, unknown> }): Promise<{ base: string; accountId: string } | { error: string }> {
  const accountId = String((ctx.auth as Record<string, unknown>).accountId || (ctx.auth as Record<string, unknown>).account_id || '')
  if (accountId) return { base: DOCUSIGN_DEFAULT_BASE, accountId }
  const token = String((ctx.auth as Record<string, unknown>).accessToken || '')
  if (!token) return { error: 'DocuSign OAuth access token is required' }
  try {
    const response = await fetchWithoutRedirects(`${DOCUSIGN_DEFAULT_BASE}/login_information`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    })
    const data = await readBoundedJson(response)
    if (!response.ok) {
      const err = (data as Record<string, unknown>)?.errorCode
      return { error: typeof err === 'string' ? err : `DocuSign API error ${response.status}` }
    }
    const accounts = Array.isArray((data as Record<string, unknown>).loginAccounts) ? (data as Record<string, unknown>).loginAccounts as Record<string, unknown>[] : []
    const first = accounts[0]
    if (!first) return { error: 'DocuSign account has no login accounts; pass accountId on the credential' }
    return {
      base: typeof first.baseUrl === 'string' && first.baseUrl ? String(first.baseUrl).replace(/\/restapi\/.*$/, '/restapi/v2.1') : DOCUSIGN_DEFAULT_BASE,
      accountId: String(first.accountId || first.account_id || ''),
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'DocuSign login request failed' }
  }
}

export interface DocusignCursor {
  lastId: string
}

/** Parse a DocuSign envelopes-list response against the cursor. Exported for tests. */
export function parseDocusignEnvelopesResponse(
  body: unknown,
  cursor: DocusignCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).envelopes : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; envelope: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const envelope = raw as Record<string, unknown>
    const id = typeof envelope.envelopeId === 'string' ? envelope.envelopeId : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    candidates.push({ id, envelope })
  }
  // DocuSign returns newest-first by default; reverse to oldest-first.
  candidates.reverse()
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const envelope = candidate.envelope
    const sender = envelope.sender && typeof envelope.sender === 'object' ? (envelope.sender as Record<string, unknown>) : {}
    events.push({
      id: candidate.id,
      payload: {
        envelopeId: candidate.id,
        status: typeof envelope.status === 'string' ? envelope.status : '',
        subject: typeof envelope.emailSubject === 'string' ? envelope.emailSubject : '',
        senderUserName: typeof sender.userName === 'string' ? sender.userName : '',
        senderEmail: typeof sender.email === 'string' ? sender.email : '',
        sentDate: typeof envelope.sentDateTime === 'string' ? envelope.sentDateTime : '',
        createdDate: typeof envelope.createdDateTime === 'string' ? envelope.createdDateTime : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const docusignEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'DocuSign credential has no OAuth access token', 401)
    const accountId = typeof config.accountId === 'string' ? config.accountId.trim() : ''
    if (accountId && (!ctx.auth.accountId || !ctx.auth.account_id)) {
      // Use the accountId from the trigger config as a fallback.
      ctx = { ...ctx, auth: { ...ctx.auth, accountId } }
    }
    const resolved = await resolveBase(ctx)
    if ('error' in resolved) throw new EventTriggerPollError('auth', resolved.error, 401)
    const { base, accountId: aid } = resolved

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const fromDate = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString().slice(0, 10)
    const params = new URLSearchParams({
      count: String(EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2),
      from_date: fromDate,
      order: 'desc',
    })
    const response = await fetchWithoutRedirects(`${base}/accounts/${encodeURIComponent(aid)}/envelopes?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('DocuSign', response, body, { notFoundIsPermanent: true })
    const { events } = parseDocusignEnvelopesResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
