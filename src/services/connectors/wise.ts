import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Wise (formerly TransferWise) connector — uses API token (HTTP Basic with
 * the API token as username and empty password).
 * API: https://docs.wise.com/api-docs/api-reference
 * The Wise profile_id is required for most operations and is read from
 * the credential's `profile_id` field (or `profileId`).
 */
const WISE_BASE = 'https://api.wise.com'

function wiseAuth(ctx: ConnectorContext): string {
  const token = String(ctx.auth.apiKey || ctx.auth.username || '')
  return 'Basic ' + Buffer.from(`${token}:`).toString('base64')
}

function wiseProfileId(ctx: ConnectorContext, input?: Record<string, unknown>): string {
  return String((input && input.profile_id) || (ctx.auth as Record<string, unknown>).profile_id || (ctx.auth as Record<string, unknown>).profileId || '')
}

const wiseConnector: ConnectorDefinition = {
  key: 'wise',
  name: 'Wise',
  operations: {
    list_profiles: {
      name: 'List Profiles',
      description: 'List Wise profiles (personal/business)',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.username || '')
        if (!token) return { data: null, error: 'Wise API token is required' }
        try {
          const response = await fetchWithoutRedirects(`${WISE_BASE}/v1/profiles`, {
            method: 'GET',
            headers: { Authorization: wiseAuth(ctx), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errArr = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errArr) && errArr.length > 0 ? String((errArr[0] as Record<string, unknown>).message || '') : `Wise API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { profiles: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Wise request failed' } }
      },
    },
    list_balances: {
      name: 'List Balances',
      description: 'List balances for a Wise profile',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.username || '')
        if (!token) return { data: null, error: 'Wise API token is required' }
        const profileId = wiseProfileId(ctx, input)
        if (!profileId) return { data: null, error: 'Wise profile_id is required (set on the credential or as input.profile_id)' }
        const params = new URLSearchParams({ type: 'STANDARD' })
        try {
          const response = await fetchWithoutRedirects(`${WISE_BASE}/v4/profiles/${encodeURIComponent(profileId)}/balances?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: wiseAuth(ctx), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errArr = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errArr) && errArr.length > 0 ? String((errArr[0] as Record<string, unknown>).message || '') : `Wise API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { balances: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Wise request failed' } }
      },
    },
    list_transfers: {
      name: 'List Transfers',
      description: 'List Wise transfers for a profile',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.username || '')
        if (!token) return { data: null, error: 'Wise API token is required' }
        const profileId = wiseProfileId(ctx, input)
        if (!profileId) return { data: null, error: 'Wise profile_id is required' }
        const limit = clampPageSize(Number(input.limit || 20), { fallback: 20, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`${WISE_BASE}/v1/transfers?profileId=${encodeURIComponent(profileId)}&limit=${limit}&offset=0`, {
            method: 'GET',
            headers: { Authorization: wiseAuth(ctx), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errArr = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errArr) && errArr.length > 0 ? String((errArr[0] as Record<string, unknown>).message || '') : `Wise API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { transfers: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Wise request failed' } }
      },
    },
    get_transfer: {
      name: 'Get Transfer',
      description: 'Get a Wise transfer by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.username || '')
        if (!token) return { data: null, error: 'Wise API token is required' }
        const transferId = String(input.transfer_id || '')
        if (!transferId) return { data: null, error: 'transfer_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${WISE_BASE}/v1/transfers/${encodeURIComponent(transferId)}`, {
            method: 'GET',
            headers: { Authorization: wiseAuth(ctx), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errArr = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errArr) && errArr.length > 0 ? String((errArr[0] as Record<string, unknown>).message || '') : `Wise API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { transfer: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Wise request failed' } }
      },
    },
    cancel_transfer: {
      name: 'Cancel Transfer',
      description: 'Cancel a Wise transfer. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.username || '')
        if (!token) return { data: null, error: 'Wise API token is required' }
        const transferId = String(input.transfer_id || '')
        if (!transferId) return { data: null, error: 'transfer_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${WISE_BASE}/v1/transfers/${encodeURIComponent(transferId)}/cancel`, {
            method: 'PUT',
            headers: { Authorization: wiseAuth(ctx), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errArr = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errArr) && errArr.length > 0 ? String((errArr[0] as Record<string, unknown>).message || '') : `Wise API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { transfer: data, canceled: true } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Wise request failed' } }
      },
    },
    list_recipients: {
      name: 'List Recipients',
      description: 'List Wise recipient accounts',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.username || '')
        if (!token) return { data: null, error: 'Wise API token is required' }
        const profileId = wiseProfileId(ctx, input)
        if (!profileId) return { data: null, error: 'Wise profile_id is required' }
        const limit = clampPageSize(Number(input.limit || 20), { fallback: 20, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`${WISE_BASE}/v1/accounts?profile=${encodeURIComponent(profileId)}&limit=${limit}&offset=0`, {
            method: 'GET',
            headers: { Authorization: wiseAuth(ctx), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errArr = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errArr) && errArr.length > 0 ? String((errArr[0] as Record<string, unknown>).message || '') : `Wise API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { recipients: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Wise request failed' } }
      },
    },
    get_quote: {
      name: 'Get Quote',
      description: 'Get a Wise exchange-rate quote',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.username || '')
        if (!token) return { data: null, error: 'Wise API token is required' }
        const sourceCurrency = String(input.source_currency || '')
        if (!sourceCurrency) return { data: null, error: 'source_currency is required (e.g. USD)' }
        const targetCurrency = String(input.target_currency || '')
        if (!targetCurrency) return { data: null, error: 'target_currency is required (e.g. EUR)' }
        const sourceAmount = Number(input.source_amount || 0)
        if (!Number.isFinite(sourceAmount) || sourceAmount <= 0) return { data: null, error: 'source_amount must be > 0' }
        const profileId = wiseProfileId(ctx, input)
        const body: Record<string, unknown> = { sourceCurrency, targetCurrency, sourceAmount, payOut: 'BALANCE' }
        if (profileId) body.profile = profileId
        try {
          const response = await fetchWithoutRedirects(`${WISE_BASE}/v2/quotes`, {
            method: 'POST',
            headers: { Authorization: wiseAuth(ctx), 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errArr = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errArr) && errArr.length > 0 ? String((errArr[0] as Record<string, unknown>).message || '') : `Wise API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { quote: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Wise request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.apiKey || ctx.auth.username || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${WISE_BASE}/v1/profiles`, {
        headers: { Authorization: wiseAuth(ctx), Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('wise', probeError); return false }
  },
}

export default wiseConnector
