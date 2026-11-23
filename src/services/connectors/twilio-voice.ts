import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Twilio Voice connector — uses Account SID + Auth Token (HTTP Basic).
 * Distinct from the WhatsApp/SMS twilio connector: this one only deals with
 * voice calls, conferences, and recordings endpoints.
 * API: https://www.twilio.com/docs/voice/api
 */
const twilioVoiceConnector: ConnectorDefinition = {
  key: 'twilio_voice',
  name: 'Twilio Voice',
  operations: {
    list_calls: {
      name: 'List Calls',
      description: 'List recent Twilio voice calls',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const accountSid = String(ctx.auth.username || (ctx.auth as Record<string, unknown>).account_sid || ctx.auth.accountId || '')
        const authToken = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).auth_token || '')
        if (!accountSid || !authToken) return { data: null, error: 'Twilio Account SID and Auth Token are required' }
        const limit = clampPageSize(input.limit, { fallback: 50, max: 1000 })
        try {
          const response = await fetchWithoutRedirects(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Calls.json?PageSize=${limit}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errMsg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Twilio API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { calls: (data as Record<string, unknown>).calls || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Twilio request failed' } }
      },
    },
    get_call: {
      name: 'Get Call',
      description: 'Get a Twilio voice call by SID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const accountSid = String(ctx.auth.username || (ctx.auth as Record<string, unknown>).account_sid || ctx.auth.accountId || '')
        const authToken = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).auth_token || '')
        if (!accountSid || !authToken) return { data: null, error: 'Twilio Account SID and Auth Token are required' }
        const callSid = String(input.call_sid || '')
        if (!callSid) return { data: null, error: 'call_sid is required' }
        try {
          const response = await fetchWithoutRedirects(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Calls/${encodeURIComponent(callSid)}.json`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Twilio API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { call: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Twilio request failed' } }
      },
    },
    make_call: {
      name: 'Make Call',
      description: 'Place an outbound voice call. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const accountSid = String(ctx.auth.username || (ctx.auth as Record<string, unknown>).account_sid || ctx.auth.accountId || '')
        const authToken = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).auth_token || '')
        if (!accountSid || !authToken) return { data: null, error: 'Twilio Account SID and Auth Token are required' }
        const to = String(input.to || '')
        if (!to) return { data: null, error: 'to is required' }
        const from = String(input.from || '')
        if (!from) return { data: null, error: 'from is required (must be a verified Twilio number)' }
        const body = new URLSearchParams({ To: to, From: from })
        if (input.url) body.set('Url', String(input.url))
        else if (input.twiml) body.set('Twiml', String(input.twiml))
        else return { data: null, error: 'url or twiml is required (the call flow URL or inline TwiML)' }
        if (input.timeout) body.set('Timeout', String(Math.trunc(Number(input.timeout))))
        try {
          const response = await fetchWithoutRedirects(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Calls.json`, {
            method: 'POST',
            headers: { Authorization: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: body.toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errMsg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Twilio API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { call: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Twilio request failed' } }
      },
    },
    end_call: {
      name: 'End Call',
      description: 'Modify an in-progress call to end it. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const accountSid = String(ctx.auth.username || (ctx.auth as Record<string, unknown>).account_sid || ctx.auth.accountId || '')
        const authToken = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).auth_token || '')
        if (!accountSid || !authToken) return { data: null, error: 'Twilio Account SID and Auth Token are required' }
        const callSid = String(input.call_sid || '')
        if (!callSid) return { data: null, error: 'call_sid is required' }
        try {
          const response = await fetchWithoutRedirects(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Calls/${encodeURIComponent(callSid)}.json`, {
            method: 'POST',
            headers: { Authorization: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: new URLSearchParams({ Status: 'completed' }).toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Twilio API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { call: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Twilio request failed' } }
      },
    },
    list_recordings: {
      name: 'List Recordings',
      description: 'List Twilio voice call recordings',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const accountSid = String(ctx.auth.username || (ctx.auth as Record<string, unknown>).account_sid || ctx.auth.accountId || '')
        const authToken = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).auth_token || '')
        if (!accountSid || !authToken) return { data: null, error: 'Twilio Account SID and Auth Token are required' }
        const limit = clampPageSize(input.limit, { fallback: 50, max: 1000 })
        try {
          const response = await fetchWithoutRedirects(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Recordings.json?PageSize=${limit}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Twilio API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { recordings: (data as Record<string, unknown>).recordings || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Twilio request failed' } }
      },
    },
    list_conferences: {
      name: 'List Conferences',
      description: 'List Twilio conferences',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const accountSid = String(ctx.auth.username || (ctx.auth as Record<string, unknown>).account_sid || ctx.auth.accountId || '')
        const authToken = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).auth_token || '')
        if (!accountSid || !authToken) return { data: null, error: 'Twilio Account SID and Auth Token are required' }
        try {
          const response = await fetchWithoutRedirects(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Conferences.json?PageSize=50`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Twilio API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { conferences: (data as Record<string, unknown>).conferences || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Twilio request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const accountSid = String(ctx.auth.username || (ctx.auth as Record<string, unknown>).account_sid || ctx.auth.accountId || '')
    const authToken = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).auth_token || '')
    if (!accountSid || !authToken) return false
    try {
      const response = await fetchWithoutRedirects(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}.json`, {
        headers: { Authorization: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'), Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('twilio_voice', probeError); return false }
  },
}

export default twilioVoiceConnector
