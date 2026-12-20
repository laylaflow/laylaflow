// Google Forms "new response" event trigger provider.
//
// GET https://forms.googleapis.com/v1/forms/{formId}/responses?filter=timestamp >= {RFC 3339}&pageSize=100
// Config: `formId` (the long id in the form's edit URL). Needs the forms.responses.readonly scope.
//
// Google's `timestamp` filter is the LAST submission time, which moves if respondents may edit their answer, so the
// request looks back one day and the trigger keeps responses whose `createTime` is at or after the cursor, deduped by
// response id. Pages (max 3) with nextPageToken.
//
// Payload: responseId, createTime, lastSubmittedTime, respondentEmail (only if the form collects it), and `answers`
// as { questionId: text } (several values joined with ", "; file uploads are skipped). Question ids are Google's, not
// the question text: use the Google Forms "get form" step to map them to titles.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'

const MAX_PAGES = 3
const LOOKBACK_MS = 24 * 3_600_000
export const GOOGLE_FORM_ID_PATTERN = /^[A-Za-z0-9_-]{10,200}$/

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {})

/** { questionId: "a, b" } from a Forms response's answers map. */
export function flattenFormAnswers(answers: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [questionId, raw] of Object.entries(record(answers))) {
    const list = record(record(raw).textAnswers).answers
    const values = (Array.isArray(list) ? list : []).map(item => str(record(item).value)).filter(Boolean)
    if (values.length > 0) out[questionId] = values.join(', ')
  }
  return out
}

/** New responses from a Forms response list. Exported for tests. */
export function parseFormResponses(body: unknown, cursor: WindowCursor) {
  const list = record(body).responses
  const rows = Array.isArray(list) ? list as Record<string, unknown>[] : []
  return pickFresh(rows, cursor,
    row => toMs(row.createTime),
    row => (typeof row.responseId === 'string' && row.responseId ? row.responseId : null),
    row => ({
      responseId: row.responseId, createTime: str(row.createTime), lastSubmittedTime: str(row.lastSubmittedTime),
      respondentEmail: str(row.respondentEmail), answers: flattenFormAnswers(row.answers),
    }))
}

export const googleFormsEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Google Forms credential has no access token', 401)
    const formId = typeof config.formId === 'string' ? config.formId.trim() : ''
    if (!GOOGLE_FORM_ID_PATTERN.test(formId)) throw new EventTriggerPollError('permanent', 'Google Forms trigger needs a valid formId (the long id in the form\'s edit URL).')
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const filter = `timestamp >= ${new Date(Math.max(0, state.since - LOOKBACK_MS)).toISOString()}`

    const rows: unknown[] = []
    let pageToken = ''
    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({ filter, pageSize: '100' })
      if (pageToken) params.set('pageToken', pageToken)
      const response = await fetchWithoutRedirects(`https://forms.googleapis.com/v1/forms/${encodeURIComponent(formId)}/responses?${params.toString()}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      if (response.status === 404) throw new EventTriggerPollError('permanent', 'Google Form not found. Check the formId and that the connected Google account can open it.', 404)
      throwForProviderStatus('Google Forms', response, body)
      if (Array.isArray(record(body).responses)) rows.push(...record(body).responses as unknown[])
      pageToken = typeof record(body).nextPageToken === 'string' ? String(record(body).nextPageToken) : ''
      if (!pageToken) break
    }
    const events = parseFormResponses({ responses: rows }, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
