import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * GoToWebinar connector — uses an OAuth2 access token passed as a Bearer.
 * API: https://developer.goto.com/guides/GoToWebinar/
 */
const GOTOWEBINAR_BASE = 'https://api.getgo.com/G2W/rest/v2'

function gotowebinarToken(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function gotowebinarHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function gotowebinarError(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.description && typeof obj.description === 'string') return obj.description
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `GoToWebinar API error ${status}`
}

const gotowebinarConnector: ConnectorDefinition = {
  key: 'gotowebinar',
  name: 'GoToWebinar',
  operations: {
    list_webinars: {
      name: 'List Webinars',
      description: 'List webinars for an organizer',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = gotowebinarToken(ctx)
        if (!token) return { data: null, error: 'GoToWebinar access token is required' }
        const organizerKey = String(input.organizer_key || '')
        if (!organizerKey) return { data: null, error: 'organizer_key is required' }
        const params = new URLSearchParams()
        if (input.from_time) params.set('fromTime', String(input.from_time))
        if (input.to_time) params.set('toTime', String(input.to_time))
        if (input.page) params.set('page', String(input.page))
        if (input.size) params.set('size', String(clampPageSize(Number(input.size), { fallback: 10, max: 100 })))
        const qs = params.toString() ? `?${params.toString()}` : ''
        try {
          const response = await fetchWithoutRedirects(`${GOTOWEBINAR_BASE}/organizers/${encodeURIComponent(organizerKey)}/webinars${qs}`, {
            method: 'GET',
            headers: gotowebinarHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: gotowebinarError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { webinars: Array.isArray(data) ? data : (data as Record<string, unknown>).webinars || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GoToWebinar request failed' } }
      },
    },
    get_webinar: {
      name: 'Get Webinar',
      description: 'Get a GoToWebinar webinar by key',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = gotowebinarToken(ctx)
        if (!token) return { data: null, error: 'GoToWebinar access token is required' }
        const organizerKey = String(input.organizer_key || '')
        if (!organizerKey) return { data: null, error: 'organizer_key is required' }
        const webinarKey = String(input.webinar_key || '')
        if (!webinarKey) return { data: null, error: 'webinar_key is required' }
        try {
          const response = await fetchWithoutRedirects(`${GOTOWEBINAR_BASE}/organizers/${encodeURIComponent(organizerKey)}/webinars/${encodeURIComponent(webinarKey)}`, {
            method: 'GET',
            headers: gotowebinarHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: gotowebinarError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { webinar: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GoToWebinar request failed' } }
      },
    },
    list_sessions: {
      name: 'List Sessions',
      description: 'List sessions of a GoToWebinar webinar',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = gotowebinarToken(ctx)
        if (!token) return { data: null, error: 'GoToWebinar access token is required' }
        const organizerKey = String(input.organizer_key || '')
        if (!organizerKey) return { data: null, error: 'organizer_key is required' }
        const webinarKey = String(input.webinar_key || '')
        if (!webinarKey) return { data: null, error: 'webinar_key is required' }
        try {
          const response = await fetchWithoutRedirects(`${GOTOWEBINAR_BASE}/organizers/${encodeURIComponent(organizerKey)}/webinars/${encodeURIComponent(webinarKey)}/sessions`, {
            method: 'GET',
            headers: gotowebinarHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: gotowebinarError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { sessions: Array.isArray(data) ? data : (data as Record<string, unknown>).sessions || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GoToWebinar request failed' } }
      },
    },
    list_attendees: {
      name: 'List Attendees',
      description: 'List attendees of a specific session of a GoToWebinar webinar',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = gotowebinarToken(ctx)
        if (!token) return { data: null, error: 'GoToWebinar access token is required' }
        const organizerKey = String(input.organizer_key || '')
        if (!organizerKey) return { data: null, error: 'organizer_key is required' }
        const webinarKey = String(input.webinar_key || '')
        if (!webinarKey) return { data: null, error: 'webinar_key is required' }
        const sessionKey = String(input.session_key || '')
        if (!sessionKey) return { data: null, error: 'session_key is required' }
        try {
          const response = await fetchWithoutRedirects(`${GOTOWEBINAR_BASE}/organizers/${encodeURIComponent(organizerKey)}/webinars/${encodeURIComponent(webinarKey)}/sessions/${encodeURIComponent(sessionKey)}/attendees`, {
            method: 'GET',
            headers: gotowebinarHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: gotowebinarError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { attendees: Array.isArray(data) ? data : (data as Record<string, unknown>).attendees || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GoToWebinar request failed' } }
      },
    },
    list_registrants: {
      name: 'List Registrants',
      description: 'List registrants of a GoToWebinar webinar',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = gotowebinarToken(ctx)
        if (!token) return { data: null, error: 'GoToWebinar access token is required' }
        const organizerKey = String(input.organizer_key || '')
        if (!organizerKey) return { data: null, error: 'organizer_key is required' }
        const webinarKey = String(input.webinar_key || '')
        if (!webinarKey) return { data: null, error: 'webinar_key is required' }
        const params = new URLSearchParams()
        if (input.page) params.set('page', String(input.page))
        if (input.size) params.set('size', String(clampPageSize(Number(input.size), { fallback: 10, max: 100 })))
        const qs = params.toString() ? `?${params.toString()}` : ''
        try {
          const response = await fetchWithoutRedirects(`${GOTOWEBINAR_BASE}/organizers/${encodeURIComponent(organizerKey)}/webinars/${encodeURIComponent(webinarKey)}/registrants${qs}`, {
            method: 'GET',
            headers: gotowebinarHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: gotowebinarError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { registrants: Array.isArray(data) ? data : (data as Record<string, unknown>).registrants || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GoToWebinar request failed' } }
      },
    },
    create_registrant: {
      name: 'Create Registrant',
      description: 'Register a person for a GoToWebinar webinar. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = gotowebinarToken(ctx)
        if (!token) return { data: null, error: 'GoToWebinar access token is required' }
        const organizerKey = String(input.organizer_key || '')
        if (!organizerKey) return { data: null, error: 'organizer_key is required' }
        const webinarKey = String(input.webinar_key || '')
        if (!webinarKey) return { data: null, error: 'webinar_key is required' }
        const email = String(input.email || '')
        if (!email) return { data: null, error: 'email is required' }
        const firstName = String(input.first_name || '')
        if (!firstName) return { data: null, error: 'first_name is required' }
        const lastName = String(input.last_name || '')
        if (!lastName) return { data: null, error: 'last_name is required' }
        const body: Record<string, unknown> = { email, firstName, lastName }
        if (input.organization) body.organization = String(input.organization)
        if (input.job_title) body.jobTitle = String(input.job_title)
        if (input.questions_and_answers && Array.isArray(input.questions_and_answers)) body.questionsAndAnswers = input.questions_and_answers
        if (input.source) body.source = String(input.source)
        const params = new URLSearchParams()
        if (input.resend_confirmation !== undefined) params.set('resendConfirmation', String(Boolean(input.resend_confirmation)))
        const qs = params.toString() ? `?${params.toString()}` : ''
        try {
          const response = await fetchWithoutRedirects(`${GOTOWEBINAR_BASE}/organizers/${encodeURIComponent(organizerKey)}/webinars/${encodeURIComponent(webinarKey)}/registrants${qs}`, {
            method: 'POST',
            headers: gotowebinarHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: gotowebinarError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { registrant: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GoToWebinar request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = gotowebinarToken(ctx)
    if (!token) return false
    try {
      // Get the organizer key from the up endpoint, then list one webinar.
      const me = await fetchWithoutRedirects('https://api.getgo.com/G2W/rest/v2/organizers/me', {
        headers: gotowebinarHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return me.ok
    } catch (probeError) { recordProbeFailure('gotowebinar', probeError); return false }
  },
}

export default gotowebinarConnector
