import { createHash } from 'node:crypto'
import { decodeJwt, type JWTPayload } from 'jose'
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'

const TABLE = 'auth_session_revocations'
const SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const USER_RETENTION_MS = 90 * 24 * 60 * 60 * 1000

export class AuthSessionRevokedError extends Error {
  readonly code = 'AUTH_SESSION_REVOKED'
  constructor() {
    super('Authentication session has been revoked')
    this.name = 'AuthSessionRevokedError'
  }
}

export class AuthSessionRevocationUnavailableError extends Error {
  readonly code = 'AUTH_SESSION_REVOCATION_UNAVAILABLE'
  constructor() {
    super('Authentication session revocation could not be verified')
    this.name = 'AuthSessionRevocationUnavailableError'
  }
}

export class InvalidAuthSessionTokenError extends Error {
  readonly code = 'INVALID_AUTH_SESSION_TOKEN'
  constructor() {
    super('Authentication session token is invalid')
    this.name = 'InvalidAuthSessionTokenError'
  }
}

/** Stable session key; token hash is a compatibility fallback for nonstandard JWTs. */
export function getSessionRevocationKey(token: string, payload: JWTPayload): string {
  const sessionId = typeof payload.session_id === 'string' ? payload.session_id.trim() : ''
  if (sessionId && sessionId.length <= 128) return `session:${sessionId}`
  return `token:${createHash('sha256').update(token).digest('hex')}`
}

function decodeVerifiedToken(token: string, expectedUserId?: string): { payload: JWTPayload; userId: string } {
  let payload: JWTPayload
  try {
    payload = decodeJwt(token)
  } catch {
    throw new InvalidAuthSessionTokenError()
  }
  const userId = typeof payload.sub === 'string' ? payload.sub : ''
  if (!userId || (expectedUserId && expectedUserId !== userId)) throw new InvalidAuthSessionTokenError()
  return { payload, userId }
}

async function persistRevocation(input: {
  revocationKey: string
  userId: string
  revokedAt: string
  expiresAt: string
  allowedSessionKey?: string | null
  providerRevoked?: boolean
}): Promise<void> {
  const { error } = await supabaseAdmin.from(TABLE).upsert({
    revocation_key: input.revocationKey,
    user_id: input.userId,
    revoked_at: input.revokedAt,
    expires_at: input.expiresAt,
    allowed_session_key: input.allowedSessionKey ?? null,
    provider_revoked: input.providerRevoked ?? false,
  }, { onConflict: 'revocation_key' })
  if (error) {
    logger.error({ userId: input.userId, error }, 'Could not persist authentication session revocation')
    throw new AuthSessionRevocationUnavailableError()
  }
  const { error: cleanupError } = await supabaseAdmin.from(TABLE).delete().lt('expires_at', new Date().toISOString())
  if (cleanupError) logger.warn({ error: cleanupError }, 'Could not prune expired authentication session revocations')
}

/** Revoke every access token sharing the current Supabase session_id. */
export async function revokeAuthSession(token: string, expectedUserId?: string): Promise<void> {
  const { payload, userId } = decodeVerifiedToken(token, expectedUserId)
  const now = Date.now()
  await persistRevocation({
    revocationKey: getSessionRevocationKey(token, payload),
    userId,
    revokedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + SESSION_RETENTION_MS).toISOString(),
  })
}

/**
 * After Supabase revokes other refresh sessions, invalidate their already-issued
 * access JWTs while allowing the password-changing session to continue.
 */
export async function revokeOtherAuthSessions(userId: string, currentToken: string): Promise<void> {
  const { payload } = decodeVerifiedToken(currentToken, userId)
  const now = Date.now()
  await persistRevocation({
    revocationKey: `user:${userId}`,
    userId,
    revokedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + USER_RETENTION_MS).toISOString(),
    allowedSessionKey: getSessionRevocationKey(currentToken, payload),
    providerRevoked: false,
  })
}

/** After a password-reset flow, invalidate all sessions until a fresh login is issued. */
export async function revokeAllAuthSessions(userId: string): Promise<void> {
  if (!userId) throw new InvalidAuthSessionTokenError()
  const now = Date.now()
  await persistRevocation({
    revocationKey: `user:${userId}`,
    userId,
    revokedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + USER_RETENTION_MS).toISOString(),
    allowedSessionKey: null,
    providerRevoked: false,
  })
}

/** Mark the provider-side refresh-session revocation as successful. */
export async function markUserRevocationProviderConfirmed(userId: string): Promise<void> {
  const { data, error } = await supabaseAdmin.from(TABLE)
    .update({ provider_revoked: true })
    .eq('revocation_key', `user:${userId}`)
    .select('revocation_key')
    .maybeSingle()
  if (error || !data) {
    logger.error({ userId, error }, 'Could not confirm provider-side session revocation')
    throw new AuthSessionRevocationUnavailableError()
  }
}

/** Roll back a reset-password denylist entry only when the password update itself failed. */
export async function cancelUserSessionRevocation(userId: string): Promise<void> {
  const { error } = await supabaseAdmin.from(TABLE).delete().eq('revocation_key', `user:${userId}`)
  if (error) {
    logger.error({ userId, error }, 'Could not roll back password-reset session revocation')
    throw new AuthSessionRevocationUnavailableError()
  }
}

/** Must run after JWT signature/issuer/expiry verification on every authenticated request. */
export async function assertAuthSessionNotRevoked(
  token: string,
  payload: JWTPayload,
  userId: string,
): Promise<void> {
  const sessionKey = getSessionRevocationKey(token, payload)
  const userKey = `user:${userId}`
  const now = new Date().toISOString()
  const { data, error } = await supabaseAdmin.from(TABLE)
    .select('revocation_key, revoked_at, allowed_session_key, provider_revoked')
    .in('revocation_key', [sessionKey, userKey])
    .gt('expires_at', now)
  if (error) {
    logger.error({ userId, error }, 'Authentication session revocation lookup failed')
    throw new AuthSessionRevocationUnavailableError()
  }

  const rows = (data || []) as Array<{ revocation_key: string; revoked_at: string; allowed_session_key: string | null; provider_revoked: boolean }>
  if (rows.some(row => row.revocation_key === sessionKey)) throw new AuthSessionRevokedError()

  const userRevocation = rows.find(row => row.revocation_key === userKey)
  if (!userRevocation || userRevocation.allowed_session_key === sessionKey) return
  if (!userRevocation.provider_revoked) throw new AuthSessionRevokedError()

  const issuedAt = typeof payload.iat === 'number' ? payload.iat * 1000 : 0
  const revokedAt = Date.parse(userRevocation.revoked_at)
  if (!Number.isFinite(revokedAt) || issuedAt <= revokedAt) throw new AuthSessionRevokedError()
}
