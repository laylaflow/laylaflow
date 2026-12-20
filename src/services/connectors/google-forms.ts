import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/** Pull the Google API error message out of the {error: {message}} shape. */
function googleErrorMessage(data: unknown): string {
  if (!data || typeof data !== 'object') return ''
  const root = data as Record<string, unknown>
  const error = root.error
  if (error && typeof error === 'object') {
    const message = (error as Record<string, unknown>).message
    if (typeof message === 'string') return message
  }
  const message = root.message
  return typeof message === 'string' ? message : ''
}

/**
 * Google Forms workflow connector — lets a LaylaFlow workflow list Google
 * Forms and read submitted responses (used in #73 — AI resume screener
 * triggered by a Google Forms job-application form).
 *
 * Auth: reuses the existing Google OAuth2 access token (the same one the
 * Gmail and Google Sheets connectors use). The customer stores the access
 * token (or full OAuth2 credential with a refresh_token) on the connector
 * credential. The connector refreshes the access token if a refresh_token is
 * present, otherwise uses the access_token as-is. API:
 * https://developers.google.com/forms/api
 *
 * Operations cover the 150-template library's needs: get_form, list_forms
 * (lists forms owned by the user via the Drive API), get_responses.
 */
const googleFormsConnector: ConnectorDefinition = {
  key: 'google_forms',
  name: 'Google Forms',
  operations: {
    get_form: {
      name: 'Get Form',
      description: 'Get a single Google Form definition by id (form id only — no full URL)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const formId = String(input.form_id || '')
        if (!formId) return { data: null, error: 'form_id is required' }
        const token = await resolveGoogleAccessToken(ctx)
        if (typeof token !== 'string') return token

        try {
          const response = await fetchWithoutRedirects(`https://forms.googleapis.com/v1/forms/${encodeURIComponent(formId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = googleErrorMessage(data)
            return { data: null, error: msg || `Google Forms API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Google Forms request failed' }
        }
      },
    },
    list_forms: {
      name: 'List Forms',
      description: 'List Google Forms owned by the user (uses the Drive API to find form files; max 100 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await resolveGoogleAccessToken(ctx)
        if (typeof token !== 'string') return token
        const page_size = clampPageSize(input.page_size, { fallback: 50, max: 100 })
        const params = new URLSearchParams({ q: "mimeType='application/vnd.google-apps.form'", pageSize: String(page_size), fields: 'files(id,name,modifiedTime)' })

        try {
          const response = await fetchWithoutRedirects(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = googleErrorMessage(data)
            return { data: null, error: msg || `Google Drive API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { forms: (data as Record<string, unknown>).files || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Google Forms request failed' }
        }
      },
    },
    get_responses: {
      name: 'List Responses',
      description: 'List submitted responses for a Google Form (max 5000 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const formId = String(input.form_id || '')
        if (!formId) return { data: null, error: 'form_id is required' }
        const token = await resolveGoogleAccessToken(ctx)
        if (typeof token !== 'string') return token
        const page_size = clampPageSize(input.page_size, { fallback: 50, max: 5000 })
        const params = new URLSearchParams({ pageSize: String(page_size) })
        if (input.filter) params.set('filter', String(input.filter))

        try {
          const response = await fetchWithoutRedirects(`https://forms.googleapis.com/v1/forms/${encodeURIComponent(formId)}/responses?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = googleErrorMessage(data)
            return { data: null, error: msg || `Google Forms API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { responses: (data as Record<string, unknown>).responses || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Google Forms request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = await resolveGoogleAccessToken(ctx)
    if (typeof token !== 'string') return false
    try {
      // List 1 file from the user's Drive as a cheap read that needs a valid token.
      const response = await fetchWithoutRedirects('https://www.googleapis.com/drive/v3/files?pageSize=1', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('google_forms', probeError)
      return false
    }
  },
}

/** Resolve a Google access token. If the credential has a refresh_token, exchange it; otherwise use the stored access token. */
export async function resolveGoogleAccessToken(ctx: ConnectorContext): Promise<string | ConnectorResponse> {
  const accessToken = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || (ctx.auth as Record<string, unknown>).apiKey || '')
  const refreshToken = String((ctx.auth as Record<string, unknown>).refreshToken || (ctx.auth as Record<string, unknown>).refresh_token || '')
  if (refreshToken) {
    const clientId = String((ctx.auth as Record<string, unknown>).clientId || (ctx.auth as Record<string, unknown>).client_id || process.env.GOOGLE_CLIENT_ID || '')
    const clientSecret = String((ctx.auth as Record<string, unknown>).clientSecret || (ctx.auth as Record<string, unknown>).client_secret || process.env.GOOGLE_CLIENT_SECRET || '')
    if (!clientId || !clientSecret) return { data: null, error: 'Google Forms needs clientId and clientSecret alongside refreshToken (or set GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET on the server)' }
    try {
      const response = await fetchWithoutRedirects('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: clientId,
          client_secret: clientSecret,
        }).toString(),
        signal: ctx.signal ?? AbortSignal.timeout(15000),
      })
      const data = await readBoundedJson(response)
      if (!response.ok) {
        const msg = (data as Record<string, unknown>)?.error_description as string || (data as Record<string, unknown>)?.error as string
        return { data: null, error: msg || `Google OAuth error ${response.status}` }
      }
      const newToken = (data as Record<string, unknown>).access_token
      return typeof newToken === 'string' ? newToken : { data: null, error: 'Google OAuth did not return an access token' }
    } catch (err) {
      return { data: null, error: err instanceof Error ? err.message : 'Google OAuth request failed' }
    }
  }
  if (!accessToken) return { data: null, error: 'Google Forms access token is required (store accessToken or refreshToken on the credential; refreshToken requires clientId/clientSecret too)' }
  return accessToken
}

export default googleFormsConnector
