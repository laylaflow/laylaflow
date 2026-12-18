// Google Forms "new response" event trigger provider.
//
// GET /v1/forms/{formId}/responses?filter=timestamp >= {time} lists submissions since the cursor. The form is chosen by
// the trigger's formId (the long id in the form's edit link). Answers are flattened to {questionId, value} pairs.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.
// Payload: response id, submission time, respondent email (when the form collects it) and the answers.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'

const FORM_ID = /^[A-Za-z0-9_-]{10,200}$/

export function validateGoogleFormsConfig(config: Record<string, unknown>): string[] {
  const formId = typeof config.formId === 'string' ? config.formId.trim() : ''
  return FORM_ID.test(formId) ? [] : ['Google Forms trigger needs the form ID (the long code in the form edit link).']
}

function flattenAnswers(raw: unknown): { questionId: string; value: string | string[] }[] {
  if (!raw || typeof raw !== 'object') return []
  const out: { questionId: string; value: string | string[] }[] = []
  for (const [questionId, answer] of Object.entries(raw as Record<string, unknown>).slice(0, 100)) {
    const values = ((answer as { textAnswers?: { answers?: { value?: unknown }[] } } | null)?.textAnswers?.answers ?? [])
      .map(item => str(item?.value, 4000)).filter(Boolean)
    if (values.length > 0) out.push({ questionId, value: values.length === 1 ? values[0] : values })
  }
  return out
}

/** Responses submitted at or after the cursor, oldest first. Exported for tests. */
export function parseGoogleFormsResponses(body: unknown, cursor: WindowCursor) {
  const rows = body && typeof body === 'object' && Array.isArray((body as { responses?: unknown }).responses) ? (body as { responses: Record<string, unknown>[] }).responses : []
  return pickFresh(rows, cursor,
    row => toMs(row.lastSubmittedTime) ?? toMs(row.createTime),
    row => (typeof row.responseId === 'string' ? row.responseId : null),
    row => ({
      id: row.responseId, submittedAt: str(row.lastSubmittedTime) || str(row.createTime),
      email: str(row.respondentEmail), answers: flattenAnswers(row.answers),
    }))
}

export const googleFormsEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Google credential has no access token', 401)
    const formId = typeof config.formId === 'string' ? config.formId.trim() : ''
    if (!FORM_ID.test(formId)) throw new EventTriggerPollError('permanent', 'Google Forms trigger needs a valid form ID', 400)
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const params = new URLSearchParams({ filter: `timestamp >= ${new Date(state.since).toISOString()}`, pageSize: '100' })
    const response = await fetchWithoutRedirects(`https://forms.googleapis.com/v1/forms/${encodeURIComponent(formId)}/responses?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Google Forms', response, body, { notFoundIsPermanent: true })
    const events = parseGoogleFormsResponses(body, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
