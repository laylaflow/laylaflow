import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Plaid connector — uses client_id + secret (in the request body).
 * API: https://plaid.com/docs/api/
 * The Plaid environment (sandbox/development/production) is selected by
 * the `environment` field on the credential. Defaults to production.
 */
const PLAID_PROD = 'https://production.plaid.com'
const PLAID_DEV = 'https://development.plaid.com'
const PLAID_SAND = 'https://sandbox.plaid.com'

function plaidBase(ctx: ConnectorContext): string {
  const env = String((ctx.auth as Record<string, unknown>).environment || (ctx.auth as Record<string, unknown>).sandbox || 'production')
  if (env === 'sandbox') return PLAID_SAND
  if (env === 'development') return PLAID_DEV
  return PLAID_PROD
}

async function plaidPost(ctx: ConnectorContext, path: string, body: Record<string, unknown>): Promise<ConnectorResponse> {
  const clientId = String(ctx.auth.clientId || ctx.auth.client_id || (ctx.auth as Record<string, unknown>).plaid_client_id || '')
  const secret = String(ctx.auth.clientSecret || ctx.auth.client_secret || (ctx.auth as Record<string, unknown>).plaid_secret || '')
  if (!clientId || !secret) return { data: null, error: 'Plaid client_id and secret are required (set as clientId and clientSecret on the credential)' }
  const fullBody = { client_id: clientId, secret, ...body }
  try {
    const response = await fetchWithoutRedirects(`${plaidBase(ctx)}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(fullBody),
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const data = await readBoundedJson(response)
    if (!response.ok) {
      const errObj = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
      const errMsg = errObj && typeof errObj.error_message === 'string' ? errObj.error_message : `Plaid API error ${response.status}`
      return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
    }
    return { data }
  } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Plaid request failed' } }
}

const plaidConnector: ConnectorDefinition = {
  key: 'plaid',
  name: 'Plaid',
  operations: {
    create_link_token: {
      name: 'Create Link Token',
      description: 'Create a Link token for opening Plaid Link in the browser. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const user = input.user
        if (!user || typeof user !== 'object') return { data: null, error: 'user is required ({client_user_id})' }
        const clientUserId = (user as Record<string, unknown>).client_user_id
        if (!clientUserId) return { data: null, error: 'user.client_user_id is required' }
        const products = input.products
        if (!Array.isArray(products) || products.length === 0) return { data: null, error: 'products array is required (e.g. ["transactions", "auth"])' }
        const countryCodes = input.country_codes
        if (!Array.isArray(countryCodes) || countryCodes.length === 0) return { data: null, error: 'country_codes array is required (e.g. ["US"])' }
        const language = String(input.language || 'en')
        const body: Record<string, unknown> = {
          user, products, country_codes: countryCodes, language,
        }
        if (input.client_name) body.client_name = String(input.client_name)
        if (input.webhook) body.webhook = String(input.webhook)
        if (input.redirect_uri) body.redirect_uri = String(input.redirect_uri)
        if (input.android_package_name) body.android_package_name = String(input.android_package_name)
        return plaidPost(ctx, '/link/token/create', body)
      },
    },
    exchange_public_token: {
      name: 'Exchange Public Token',
      description: 'Exchange a public token (from Plaid Link) for an access token. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const publicToken = String(input.public_token || '')
        if (!publicToken) return { data: null, error: 'public_token is required' }
        return plaidPost(ctx, '/item/public_token/exchange', { public_token: publicToken })
      },
    },
    get_accounts: {
      name: 'Get Accounts',
      description: 'List accounts for an access token',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const accessToken = String(input.access_token || '')
        if (!accessToken) return { data: null, error: 'access_token is required' }
        return plaidPost(ctx, '/accounts/get', { access_token: accessToken })
      },
    },
    get_account_balance: {
      name: 'Get Account Balance',
      description: 'Get balances for accounts on an access token',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const accessToken = String(input.access_token || '')
        if (!accessToken) return { data: null, error: 'access_token is required' }
        return plaidPost(ctx, '/accounts/balance/get', { access_token: accessToken })
      },
    },
    get_transactions: {
      name: 'Get Transactions',
      description: 'List transactions for an access token in a date range',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const accessToken = String(input.access_token || '')
        if (!accessToken) return { data: null, error: 'access_token is required' }
        const startDate = String(input.start_date || '')
        if (!startDate) return { data: null, error: 'start_date is required (YYYY-MM-DD)' }
        const endDate = String(input.end_date || '')
        if (!endDate) return { data: null, error: 'end_date is required (YYYY-MM-DD)' }
        const count = clampPageSize(Number(input.count || 100), { fallback: 100, max: 100 })
        const body: Record<string, unknown> = { access_token: accessToken, start_date: startDate, end_date: endDate, count }
        if (input.offset) body.offset = Math.min(Math.max(Math.trunc(Number(input.offset)), 0), 1000000)
        return plaidPost(ctx, '/transactions/get', body)
      },
    },
    get_identity: {
      name: 'Get Identity',
      description: 'Get identity (name, email, phone) for an access token',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const accessToken = String(input.access_token || '')
        if (!accessToken) return { data: null, error: 'access_token is required' }
        return plaidPost(ctx, '/identity/get', { access_token: accessToken })
      },
    },
    create_sandbox_public_token: {
      name: 'Create Sandbox Public Token (test only)',
      description: 'Create a sandbox public token (only works against the sandbox environment). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const institutionId = String(input.institution_id || '')
        if (!institutionId) return { data: null, error: 'institution_id is required' }
        const products = input.initial_products
        if (!Array.isArray(products) || products.length === 0) return { data: null, error: 'initial_products array is required' }
        const publicTokenBody: Record<string, unknown> = { institution_id: institutionId, initial_products: products }
        if (input.options && typeof input.options === 'object') publicTokenBody.options = input.options
        return plaidPost(ctx, '/sandbox/public_token/create', publicTokenBody)
      },
    },
    invalidate_access_token: {
      name: 'Invalidate Access Token',
      description: 'Revoke an access token. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const accessToken = String(input.access_token || '')
        if (!accessToken) return { data: null, error: 'access_token is required' }
        return plaidPost(ctx, '/item/access_token/invalidate', { access_token: accessToken })
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const clientId = String(ctx.auth.clientId || ctx.auth.client_id || '')
    const secret = String(ctx.auth.clientSecret || ctx.auth.client_secret || '')
    if (!clientId || !secret) return false
    // Plaid has no direct "ping" — call /institutions/get with an empty query.
    try {
      const response = await fetchWithoutRedirects(`${plaidBase(ctx)}/institutions/get`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ client_id: clientId, secret, count: 1, offset: 0, country_codes: ['US'] }),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('plaid', probeError); return false }
  },
}

export default plaidConnector
