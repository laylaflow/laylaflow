import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * DocuSign connector — uses OAuth2 access token (Bearer).
 * The user can also supply an "account_id" field on the credential (the
 * DocuSign account ID) so the connector can pick the right base URI from
 * the user's account info. Falls back to https://www.docusign.net if no
 * account_id is supplied.
 * API: https://developers.docusign.com/
 */
const DOCUSIGN_DEFAULT_BASE = 'https://www.docusign.net/restapi/v2.1'

async function resolveBase(ctx: ConnectorContext): Promise<{ base: string; accountId: string } | { error: string }> {
  const accountId = String((ctx.auth as Record<string, unknown>).accountId || (ctx.auth as Record<string, unknown>).account_id || '')
  if (accountId) return { base: DOCUSIGN_DEFAULT_BASE, accountId }
  // Fall back to /login_information to discover the account_id and base URI.
  const token = String(ctx.auth.accessToken || '')
  if (!token) return { error: 'DocuSign OAuth access token is required' }
  try {
    const response = await fetchWithoutRedirects(`${DOCUSIGN_DEFAULT_BASE}/login_information`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const data = await readBoundedJson(response)
    if (!response.ok) {
      const err = (data as Record<string, unknown>)?.errorCode; const errMsg = typeof err === 'string' ? err : `DocuSign API error ${response.status}`
      return { error: errMsg }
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

const docusignConnector: ConnectorDefinition = {
  key: 'docusign',
  name: 'DocuSign',
  operations: {
    list_envelopes: {
      name: 'List Envelopes',
      description: 'List envelopes in the DocuSign account',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'DocuSign OAuth access token is required' }
        const resolved = await resolveBase(ctx)
        if ('error' in resolved) return { data: null, error: resolved.error }
        const { base, accountId } = resolved
        const count = clampPageSize(Number(input.count || 10), { fallback: 10, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`${base}/accounts/${encodeURIComponent(accountId)}/envelopes?count=${count}&from_date=${encodeURIComponent(String(input.from_date || new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString().slice(0, 10)))}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.errorCode; const errMsg = typeof err === 'string' ? err : `DocuSign API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { envelopes: (data as Record<string, unknown>).envelopes || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'DocuSign request failed' } }
      },
    },
    get_envelope: {
      name: 'Get Envelope',
      description: 'Get a DocuSign envelope by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'DocuSign OAuth access token is required' }
        const envelopeId = String(input.envelope_id || '')
        if (!envelopeId) return { data: null, error: 'envelope_id is required' }
        const resolved = await resolveBase(ctx)
        if ('error' in resolved) return { data: null, error: resolved.error }
        const { base, accountId } = resolved
        try {
          const response = await fetchWithoutRedirects(`${base}/accounts/${encodeURIComponent(accountId)}/envelopes/${encodeURIComponent(envelopeId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.errorCode; const errMsg = typeof err === 'string' ? err : `DocuSign API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { envelope: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'DocuSign request failed' } }
      },
    },
    list_recipients: {
      name: 'List Recipients',
      description: 'List recipients of a DocuSign envelope',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'DocuSign OAuth access token is required' }
        const envelopeId = String(input.envelope_id || '')
        if (!envelopeId) return { data: null, error: 'envelope_id is required' }
        const resolved = await resolveBase(ctx)
        if ('error' in resolved) return { data: null, error: resolved.error }
        const { base, accountId } = resolved
        try {
          const response = await fetchWithoutRedirects(`${base}/accounts/${encodeURIComponent(accountId)}/envelopes/${encodeURIComponent(envelopeId)}/recipients`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.errorCode; const errMsg = typeof err === 'string' ? err : `DocuSign API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { recipients: (data as Record<string, unknown>).signers || [], carbonCopies: (data as Record<string, unknown>).carbonCopies || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'DocuSign request failed' } }
      },
    },
    send_envelope: {
      name: 'Send Envelope',
      description: 'Send an envelope for signature. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'DocuSign OAuth access token is required' }
        const signers = input.signers
        if (!Array.isArray(signers) || signers.length === 0) return { data: null, error: 'signers array is required (each with email, name, recipientId)' }
        const emailSubject = String(input.email_subject || 'Please sign this document')
        const documents = input.documents
        if (!Array.isArray(documents) || documents.length === 0) return { data: null, error: 'documents array is required (each with documentId, name, fileExtension)' }
        const body: Record<string, unknown> = {
          emailSubject,
          documents: documents as unknown[],
          recipients: { signers: signers as unknown[] },
          status: 'sent',
        }
        const resolved = await resolveBase(ctx)
        if ('error' in resolved) return { data: null, error: resolved.error }
        const { base, accountId } = resolved
        try {
          const response = await fetchWithoutRedirects(`${base}/accounts/${encodeURIComponent(accountId)}/envelopes`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.errorCode; const errMsg = typeof err === 'string' ? err : `DocuSign API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { envelopeId: (data as Record<string, unknown>).envelopeId, envelope: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'DocuSign request failed' } }
      },
    },
    create_envelope_draft: {
      name: 'Create Draft Envelope',
      description: 'Create a draft envelope (not sent yet). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'DocuSign OAuth access token is required' }
        const signers = input.signers
        if (!Array.isArray(signers) || signers.length === 0) return { data: null, error: 'signers array is required (each with email, name, recipientId)' }
        const emailSubject = String(input.email_subject || 'Draft document')
        const documents = input.documents
        if (!Array.isArray(documents) || documents.length === 0) return { data: null, error: 'documents array is required' }
        const body: Record<string, unknown> = {
          emailSubject,
          documents: documents as unknown[],
          recipients: { signers: signers as unknown[] },
          status: 'created',
        }
        const resolved = await resolveBase(ctx)
        if ('error' in resolved) return { data: null, error: resolved.error }
        const { base, accountId } = resolved
        try {
          const response = await fetchWithoutRedirects(`${base}/accounts/${encodeURIComponent(accountId)}/envelopes`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.errorCode; const errMsg = typeof err === 'string' ? err : `DocuSign API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { envelopeId: (data as Record<string, unknown>).envelopeId, envelope: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'DocuSign request failed' } }
      },
    },
    void_envelope: {
      name: 'Void Envelope',
      description: 'Void an in-progress envelope. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'DocuSign OAuth access token is required' }
        const envelopeId = String(input.envelope_id || '')
        if (!envelopeId) return { data: null, error: 'envelope_id is required' }
        const reason = String(input.voided_reason || 'Voided by FlowPilot workflow')
        const resolved = await resolveBase(ctx)
        if ('error' in resolved) return { data: null, error: resolved.error }
        const { base, accountId } = resolved
        try {
          const response = await fetchWithoutRedirects(`${base}/accounts/${encodeURIComponent(accountId)}/envelopes/${encodeURIComponent(envelopeId)}`, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ status: 'voided', voidedReason: reason }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.errorCode; const errMsg = typeof err === 'string' ? err : `DocuSign API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { envelopeId, voided: true } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'DocuSign request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) return false
    const resolved = await resolveBase(ctx)
    if ('error' in resolved) {
      recordProbeFailure('docusign', new Error(resolved.error))
      return false
    }
    return true
  },
}

export default docusignConnector
