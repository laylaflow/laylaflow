import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * M-Pesa (Safaricom Daraja API) workflow connector — lets a FlowPilot
 * workflow query and act on a customer's M-Pesa account (query balance,
 * get transaction status, reverse a transaction). Distinct from any
 * platform billing flow that handles FlowPilot's own subscription
 * payments.
 *
 * Auth: M-Pesa Daraja uses OAuth2 — a consumer key + secret is exchanged
 * for a short-lived access token (Bearer). The customer stores the
 * consumer key and secret as the connector credential (api_key auth
 * type, with the apiKey string shaped "consumerKey:consumerSecret", or
 * as basic_auth with username=consumerKey, password=consumerSecret).
 * API: https://developer.safaricom.co.ke/APIs/
 *
 * Operations cover the 150-template library's needs: query_balance,
 * get_transaction_status, reverse_transaction, and stk_push (the
 * payment-request prompt that asks the customer to enter their M-Pesa
 * PIN). All operations auto-fetch and refresh the access token.
 */
const mpesaConnector: ConnectorDefinition = {
  key: 'mpesa',
  name: 'M-Pesa',
  operations: {
    query_balance: {
      name: 'Query Account Balance',
      description: 'Query the M-Pesa account balance for the configured shortcode',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await getMpeseaAccessToken(ctx)
        if (typeof token !== 'string') return token
        const shortcode = String(input.shortcode || (ctx.auth as Record<string, unknown>).shortcode || '')
        if (!shortcode) return { data: null, error: 'shortcode is required (pass it in the input or store it on the credential as shortcode)' }
        const initiator = String(input.initiator || 'flowpilot')
        const security_credential = String(input.security_credential || '')
        if (!security_credential) return { data: null, error: 'security_credential is required (the M-Pesa initiator password encrypted with the Safaricom cert)' }

        const body: Record<string, unknown> = {
          Initiator: initiator,
          SecurityCredential: security_credential,
          CommandID: 'AccountBalance',
          PartyIdentifier: shortcode,
          PartyA: shortcode,
          IdentifierType: '4',
          Remarks: String(input.remarks || 'balance query'),
          QueueTimeOutURL: String(input.queue_timeout_url || ''),
          ResultURL: String(input.result_url || ''),
        }

        try {
          const response = await fetchWithoutRedirects('https://api.safaricom.co.ke/mpesa/accountbalance/v1/query', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.errorMessage as string
            return { data, error: msg || `M-Pesa API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'M-Pesa request failed' }
        }
      },
    },
    get_transaction_status: {
      name: 'Get Transaction Status',
      description: 'Query the status of an M-Pesa transaction by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await getMpeseaAccessToken(ctx)
        if (typeof token !== 'string') return token
        const transaction_id = String(input.transaction_id || '')
        if (!transaction_id) return { data: null, error: 'transaction_id is required' }
        const party_a = String(input.party_a || (ctx.auth as Record<string, unknown>).shortcode || '')
        if (!party_a) return { data: null, error: 'party_a (the shortcode that initiated the transaction) is required' }
        const initiator = String(input.initiator || 'flowpilot')
        const security_credential = String(input.security_credential || '')
        if (!security_credential) return { data: null, error: 'security_credential is required' }

        const body: Record<string, unknown> = {
          Initiator: initiator,
          SecurityCredential: security_credential,
          CommandID: 'TransactionStatusQuery',
          TransactionID: transaction_id,
          PartyA: party_a,
          IdentifierType: '4',
          ResultType: '0',
          Remarks: String(input.remarks || 'status query'),
          QueueTimeOutURL: String(input.queue_timeout_url || ''),
          ResultURL: String(input.result_url || ''),
        }

        try {
          const response = await fetchWithoutRedirects('https://api.safaricom.co.ke/mpesa/transactionstatus/v1/query', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.errorMessage as string
            return { data, error: msg || `M-Pesa API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'M-Pesa request failed' }
        }
      },
    },
    reverse_transaction: {
      name: 'Reverse Transaction',
      description: 'Reverse an M-Pesa transaction. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await getMpeseaAccessToken(ctx)
        if (typeof token !== 'string') return token
        const transaction_id = String(input.transaction_id || '')
        if (!transaction_id) return { data: null, error: 'transaction_id is required' }
        const receiver_party = String(input.receiver_party || (ctx.auth as Record<string, unknown>).shortcode || '')
        if (!receiver_party) return { data: null, error: 'receiver_party (the shortcode that received the original transaction) is required' }
        const initiator = String(input.initiator || 'flowpilot')
        const security_credential = String(input.security_credential || '')
        if (!security_credential) return { data: null, error: 'security_credential is required' }

        const body: Record<string, unknown> = {
          Initiator: initiator,
          SecurityCredential: security_credential,
          CommandID: 'TransactionReversal',
          TransactionID: transaction_id,
          ReceiverParty: receiver_party,
          RecieverIdentifierType: '4',
          Remarks: String(input.remarks || 'reversal'),
          Amount: input.amount ? Number(input.amount) : undefined,
          QueueTimeOutURL: String(input.queue_timeout_url || ''),
          ResultURL: String(input.result_url || ''),
        }

        try {
          const response = await fetchWithoutRedirects('https://api.safaricom.co.ke/mpesa/reversal/v1/request', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.errorMessage as string
            return { data, error: msg || `M-Pesa API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'M-Pesa request failed' }
        }
      },
    },
    stk_push: {
      name: 'STK Push (Payment Prompt)',
      description: 'Prompt a customer to enter their M-Pesa PIN to authorise a payment. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await getMpeseaAccessToken(ctx)
        if (typeof token !== 'string') return token
        const business_short_code = String(input.business_short_code || (ctx.auth as Record<string, unknown>).shortcode || '')
        if (!business_short_code) return { data: null, error: 'business_short_code is required' }
        const phone = String(input.phone || '')
        if (!phone) return { data: null, error: 'phone (the customer phone number, format 2547XXXXXXXX) is required' }
        const amount = input.amount === undefined || input.amount === null ? undefined : Number(input.amount)
        if (amount === undefined || Number.isNaN(amount)) return { data: null, error: 'amount (a non-negative integer) is required' }
        const passkey = String(input.passkey || (ctx.auth as Record<string, unknown>).passkey || '')
        if (!passkey) return { data: null, error: 'passkey is required (store it on the credential as passkey)' }
        const callback_url = String(input.callback_url || '')
        if (!callback_url) return { data: null, error: 'callback_url is required (where M-Pesa posts the result)' }

        const password = btoa(`${business_short_code}${passkey}${mpesaTimestamp()}`)

        const body: Record<string, unknown> = {
          BusinessShortCode: business_short_code,
          Password: password,
          Timestamp: mpesaTimestamp(),
          TransactionType: String(input.transaction_type || 'CustomerPayBillOnline'),
          Amount: amount,
          PartyA: phone,
          PartyB: business_short_code,
          PhoneNumber: phone,
          CallBackURL: callback_url,
          AccountReference: String(input.account_reference || 'flowpilot'),
          TransactionDesc: String(input.transaction_desc || 'payment'),
        }

        try {
          const response = await fetchWithoutRedirects('https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.errorMessage as string
            return { data, error: msg || `M-Pesa API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'M-Pesa request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = await getMpeseaAccessToken(ctx)
    if (typeof token !== 'string') {
      recordProbeFailure('mpesa', new Error(token.error || 'M-Pesa token request failed'))
      return false
    }
    return Boolean(token)
  },
}

/** Returns the current timestamp in the YYYYMMDDHHmmss format M-Pesa expects. */
function mpesaTimestamp(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

/**
 * Exchanges the consumer key + secret for an OAuth2 access token. Returns
 * the token string on success, or a ConnectorResponse-shaped error on
 * failure (so callers can `return token` directly when typeof !== 'string').
 */
async function getMpeseaAccessToken(ctx: ConnectorContext): Promise<string | ConnectorResponse> {
  let consumerKey = ''
  let consumerSecret = ''
  if (ctx.auth.apiKey) {
    const raw = String(ctx.auth.apiKey)
    const separator = raw.indexOf(':')
    if (separator > 0) { consumerKey = raw.slice(0, separator); consumerSecret = raw.slice(separator + 1) }
  }
  if (!consumerKey && ctx.auth.username) { consumerKey = String(ctx.auth.username); consumerSecret = String(ctx.auth.password || '') }
  if (!consumerKey || !consumerSecret) return { data: null, error: 'M-Pesa consumer key and secret are required (store as api_key shaped "consumerKey:consumerSecret" or as basic_auth)' }

  const auth = btoa(`${consumerKey}:${consumerSecret}`)
  try {
    const response = await fetchWithoutRedirects('https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials', {
      method: 'GET',
      headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(15000),
    })
    const data = await readBoundedJson(response)
    if (!response.ok) {
      const msg = (data as Record<string, unknown>)?.errorMessage as string
      return { data: null, error: msg || `M-Pesa OAuth error ${response.status}` }
    }
    const token = (data as Record<string, unknown>).access_token
    return typeof token === 'string' ? token : { data: null, error: 'M-Pesa OAuth did not return an access token' }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'M-Pesa OAuth request failed' }
  }
}

export default mpesaConnector
