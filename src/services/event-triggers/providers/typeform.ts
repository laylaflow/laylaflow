// Typeform "new response" event trigger provider.
//
// GET /forms/{formId}/responses?since={time}&sort=submitted_at,asc returns responses submitted at or after `since`.
// The cursor is the submission time of the last delivered response plus the ids already delivered at that exact
// time, so two responses with the same timestamp are neither lost nor repeated.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.
// Payload: response id, submitted/landed times, each answer as {fieldId, type, value}, hidden fields, score.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const FORM_ID = /^[A-Za-z0-9_-]{3,64}$/

export interface TypeformCursor { since: string; seen: string[] }

export function validateTypeformConfig(config: Record<string, unknown>): string[] {
  const formId = typeof config.formId === 'string' ? config.formId.trim() : ''
  return FORM_ID.test(formId) ? [] : ['Typeform trigger needs the form ID (the code in the form link).']
}

function answerValue(answer: Record<string, unknown>): unknown {
  const type = typeof answer.type === 'string' ? answer.type : ''
  const raw = answer[type]
  if (type === 'choice' && raw && typeof raw === 'object') return (raw as { label?: unknown; other?: unknown }).label ?? (raw as { other?: unknown }).other ?? ''
  if (type === 'choices' && raw && typeof raw === 'object') {
    const labels = (raw as { labels?: unknown; other?: unknown }).labels
    return Array.isArray(labels) ? labels : []
  }
  if (typeof raw === 'string') return raw.length > 4000 ? raw.slice(0, 3999) + '…' : raw
  return raw ?? null
}

/** Responses after the cursor, oldest first. Exported for tests. */
export function parseTypeformResponses(body: unknown, cursor: TypeformCursor): { id: string; payload: Record<string, unknown>; cursor: unknown }[] {
  const items = body && typeof body === 'object' && Array.isArray((body as { items?: unknown }).items) ? (body as { items: Record<string, unknown>[] }).items : []
  const seen = new Set(cursor.seen)
  const fresh = items
    .filter(item => item && typeof item === 'object' && typeof item.token === 'string' && typeof item.submitted_at === 'string')
    .filter(item => {
      const at = item.submitted_at as string
      return at > cursor.since || (at === cursor.since && !seen.has(item.token as string))
    })
    .sort((a, b) => ((a.submitted_at as string) < (b.submitted_at as string) ? -1 : (a.submitted_at as string) > (b.submitted_at as string) ? 1 : 0))
    .slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const out: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  let since = cursor.since
  let ids = [...cursor.seen]
  for (const item of fresh) {
    const at = item.submitted_at as string
    const token = item.token as string
    if (at !== since) { since = at; ids = [] }
    ids = [...ids, token].slice(-50)
    const answers = Array.isArray(item.answers) ? item.answers as Record<string, unknown>[] : []
    out.push({
      id: token,
      payload: {
        responseId: token,
        submittedAt: at,
        landedAt: typeof item.landed_at === 'string' ? item.landed_at : '',
        answers: answers.slice(0, 200).map(answer => ({
          fieldId: answer.field && typeof answer.field === 'object' && typeof (answer.field as { id?: unknown }).id === 'string' ? (answer.field as { id: string }).id : '',
          type: typeof answer.type === 'string' ? answer.type : '',
          value: answerValue(answer),
        })),
        hidden: item.hidden && typeof item.hidden === 'object' ? item.hidden : {},
        score: item.calculated && typeof item.calculated === 'object' ? (item.calculated as { score?: unknown }).score ?? null : null,
      },
      cursor: { since, seen: ids },
    })
  }
  return out
}

export const typeformEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Typeform credential has no access token', 401)
    const formId = typeof config.formId === 'string' ? config.formId.trim() : ''
    if (!FORM_ID.test(formId)) throw new EventTriggerPollError('permanent', 'Typeform trigger needs the form ID')

    if (cursor === null || cursor === undefined) return { events: [], nextCursor: { since: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), seen: [] } }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { since?: unknown; seen?: unknown }) : {}
    const state: TypeformCursor = {
      since: typeof parsed.since === 'string' ? parsed.since : new Date().toISOString(),
      seen: Array.isArray(parsed.seen) ? parsed.seen.filter((id): id is string => typeof id === 'string') : [],
    }
    const params = new URLSearchParams({ since: state.since, sort: 'submitted_at,asc', page_size: '100', completed: 'true' })
    const response = await fetchWithoutRedirects(`https://api.typeform.com/forms/${encodeURIComponent(formId)}/responses?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Typeform', response, body, { notFoundIsPermanent: true })
    const events = parseTypeformResponses(body, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
