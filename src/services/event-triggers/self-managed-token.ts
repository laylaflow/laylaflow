// Access tokens for credentials that carry their own OAuth app (Xero, QuickBooks, Zoom, Dropbox, Google Forms).
//
// These credentials store a client id and secret (plus a refresh token, or an account id for Zoom's
// server-to-server flow) and NO access token: each connector exchanges them for a short-lived token on every call.
// The poller does the same through the connector's own exchange function, so a trigger and a workflow step behave
// identically. Xero and QuickBooks issue a new refresh token on every exchange; the exchange saves it through
// ctx.persistCredentialFields, which the poller provides exactly like the normal execution path does.
//
// A stored access token, if any, is ignored for these integrations: the connectors never use one.

import type { ConnectorContext, ConnectorResponse } from '@/services/connectors/types'
import { refreshDropboxToken } from '@/services/connectors/dropbox'
import { resolveGoogleAccessToken } from '@/services/connectors/google-forms'
import { refreshQuickBooksToken } from '@/services/connectors/quickbooks'
import { refreshXeroToken } from '@/services/connectors/xero'
import { refreshZoomToken } from '@/services/connectors/zoom'
import { EventTriggerPollError } from './types'

export type SelfManagedTokenMinter = (ctx: ConnectorContext) => Promise<string | ConnectorResponse>
export type SelfManagedTokenMinterMap = Partial<Record<string, SelfManagedTokenMinter>>

/** Integrations whose credentials are exchanged for an access token on every call, keyed by integration id. */
export const SELF_MANAGED_TOKEN_MINTERS: SelfManagedTokenMinterMap = {
  xero: refreshXeroToken,
  quickbooks: refreshQuickBooksToken,
  zoom: refreshZoomToken,
  dropbox: refreshDropboxToken,
  google_forms: resolveGoogleAccessToken,
}

const REJECTED = /invalid_grant|invalid_client|unauthorized_client|invalid_token|access_denied|OAuth error (?:400|401|403)\b/i
const MISCONFIGURED = /credentials are required|invalid_request|invalid_scope/i

/**
 * Turn a failed token exchange into the poll outcome it deserves: a rejected or revoked credential disables the
 * trigger at once, a missing or malformed setting counts toward the usual failure limit, and anything else (network,
 * provider outage) backs off and retries.
 */
export function classifyTokenMintFailure(integration: string, response: ConnectorResponse): EventTriggerPollError {
  const detail = String(response.error || 'token exchange failed')
  if (REJECTED.test(detail)) return new EventTriggerPollError('auth', `${integration} rejected the credential: ${detail}`)
  if (MISCONFIGURED.test(detail)) return new EventTriggerPollError('permanent', `${integration} credential is incomplete or invalid: ${detail}`)
  return new EventTriggerPollError('server', `${integration} token exchange failed: ${detail}`)
}

/** Run the exchange. Resolves to the access token, or the classified failure; never throws. */
export async function mintSelfManagedAccessToken(
  integration: string,
  minter: SelfManagedTokenMinter,
  ctx: ConnectorContext,
): Promise<{ ok: true; accessToken: string } | { ok: false; error: EventTriggerPollError }> {
  try {
    const result = await minter(ctx)
    if (typeof result === 'string') {
      return result ? { ok: true, accessToken: result } : { ok: false, error: new EventTriggerPollError('server', `${integration} token exchange returned an empty token`) }
    }
    return { ok: false, error: classifyTokenMintFailure(integration, result) }
  } catch (error) {
    return { ok: false, error: classifyTokenMintFailure(integration, { data: null, error: error instanceof Error ? error.message : 'token exchange failed' }) }
  }
}
