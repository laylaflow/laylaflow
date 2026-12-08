import crypto from 'node:crypto'
import { TABLES, supabaseAdmin } from '@/lib/db'
import { sanitizeErrorMessage } from '@/lib/redaction'
import logger from '@/lib/logger'
import { decryptCredentialAsync, encryptCredential } from '@/services/credential-vault'
import { credentialCache } from '@/services/credential-cache'
import { getOAuthProvider, refreshAccessToken } from '@/services/connectors/oauth-providers'
import { emitCredentialRotated } from '@/services/event-emitter'
import { findSlackCredential, sendSlackAlert } from '@/services/failure-alert-sweep'
import { loadIntegrationManifest } from '@/services/connector-sdk'

const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000
const REFRESH_WINDOW_MS = 2 * 24 * 60 * 60 * 1000
const ALERT_7D_MS = 7 * 24 * 60 * 60 * 1000
const ALERT_24H_MS = 24 * 60 * 60 * 1000
const PAGE_SIZE = 500
const MANUAL_REAUTH_INTEGRATIONS = new Set(['facebook', 'facebook_pages', 'facebook_messenger', 'facebook_lead_ads', 'instagram', 'linkedin'])
const RESEND_URL = 'https://api.resend.com/emails'

type TokenHealthCredential = {
  id: string
  project_id: string
  integration_id: string
  name: string
  auth_type: string
  is_valid: boolean
  encrypted_data: string | null
  token_expires_at: string | null
  expiry_alert_sent_7d: boolean
  expiry_alert_sent_24h: boolean
}

type TokenRefreshResult = { expiresAt: number; refreshed: boolean }

type TokenHealthAlert = {
  subject: string
  text: string
  html: string
}

let sweepTimer: ReturnType<typeof setInterval> | undefined
let sweepPromise: Promise<{ checked: number; refreshed: number; alerted: number }> | null = null

export function parseCredentialExpiry(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 1_000_000_000_000) return value
    if (value > 1_000_000_000) return value * 1000
    return null
  }
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value)
    if (Number.isFinite(numeric)) return parseCredentialExpiry(numeric)
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

export function isManualReauthIntegration(integrationId: string): boolean {
  return MANUAL_REAUTH_INTEGRATIONS.has(integrationId.toLowerCase())
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

export function buildTokenHealthAlert(params: {
  integrationName: string
  credentialName: string
  threshold: '7d' | '24h'
  expiresAt: string
  reconnectUrl: string
}): TokenHealthAlert {
  const windowLabel = params.threshold === '7d' ? '7 days' : '24 hours'
  const subject = '[LaylaFlow] Reconnect ' + params.integrationName + ' within ' + windowLabel
  const action = params.reconnectUrl
    ? 'Reconnect this account before scheduled workflows fail: ' + params.reconnectUrl
    : 'Open LaylaFlow → Credentials and reconnect this account before scheduled workflows fail.'
  const text = [
    'The ' + params.integrationName + ' connection "' + params.credentialName + '" expires at ' + params.expiresAt + '.',
    '',
    action,
    '',
    'LaylaFlow will refresh supported OAuth tokens automatically. If automatic refresh cannot recover this token, reconnect the account.',
  ].join('\n')
  const html = '<p>The <strong>' + escapeHtml(params.integrationName) + '</strong> connection "<strong>' + escapeHtml(params.credentialName) + '</strong>" expires at ' + escapeHtml(params.expiresAt) + '.</p><p>' + (params.reconnectUrl ? '<a href="' + escapeHtml(params.reconnectUrl) + '">Reconnect account</a>' : 'Open LaylaFlow → Credentials and reconnect this account.') + '</p><p>LaylaFlow will refresh supported OAuth tokens automatically. If automatic refresh cannot recover this token, reconnect the account.</p>'
  return { subject, text, html }
}

function reconnectUrl(credential: TokenHealthCredential): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || '').trim().replace(/\/+$/, '')
  if (!base) return ''
  const query = new URLSearchParams({
    reconnectCredentialId: credential.id,
    reconnectProjectId: credential.project_id,
    reconnectIntegrationId: credential.integration_id,
  })
  return base + '/app?' + query.toString()
}

async function sendTokenHealthEmail(to: string[], alert: TokenHealthAlert): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY
  const from = process.env.NOTIFICATION_FROM_EMAIL
  if (!apiKey || !from || to.length === 0) return false
  try {
    const response = await fetch(RESEND_URL, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to, subject: alert.subject, text: alert.text, html: alert.html }),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
    await response.body?.cancel().catch(() => undefined)
    return response.ok
  } catch (error) {
    logger.warn({ error: error instanceof Error ? error.message : 'unknown' }, 'Token health email could not be sent')
    return false
  }
}

async function tokenHealthRecipients(orgId: string): Promise<string[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.organization_members)
    .select('email')
    .eq('org_id', orgId)
    .eq('status', 'active')
    .in('role', ['owner', 'admin'])
  if (error) {
    logger.warn({ orgId, error: error.message }, 'Could not resolve token health email recipients')
    return []
  }
  return [...new Set((data || []).map(row => typeof row.email === 'string' ? row.email.trim() : '').filter(email => /^[^\s<>]+@[^\s<>]+$/.test(email)))]
}

async function deliverTokenHealthAlert(credential: TokenHealthCredential, orgId: string, threshold: '7d' | '24h', expiresAt: number): Promise<string[]> {
  const integrationName = loadIntegrationManifest(credential.integration_id)?.name || credential.integration_id
  const url = reconnectUrl(credential)
  const alert = buildTokenHealthAlert({
    integrationName,
    credentialName: credential.name || integrationName,
    threshold,
    expiresAt: new Date(expiresAt).toISOString(),
    reconnectUrl: url,
  })
  const channels: string[] = []
  const recipients = await tokenHealthRecipients(orgId)
  if (await sendTokenHealthEmail(recipients, alert)) channels.push('email')

  const slack = await findSlackCredential(credential.project_id)
  if (slack && await sendSlackAlert(slack.token, slack.channel, alert.text)) channels.push('slack')
  return channels
}


async function refreshCredentialToken(credential: TokenHealthCredential, orgId: string, refreshToken: string): Promise<TokenRefreshResult | null> {
  const provider = getOAuthProvider(credential.integration_id)
  if (!provider || isManualReauthIntegration(credential.integration_id)) return null

  const ownerId = crypto.randomUUID()
  const { data: acquired, error: lockError } = await supabaseAdmin.rpc('try_acquire_credential_refresh_lock', {
    p_credential_id: credential.id,
    p_owner_id: ownerId,
    p_ttl_seconds: 60,
  })
  if (lockError || acquired !== true) return null

  try {
    const { data: current, error: readError } = await supabaseAdmin
      .from(TABLES.credentials)
      .select('encrypted_data, token_expires_at')
      .eq('id', credential.id)
      .eq('project_id', credential.project_id)
      .maybeSingle()
    if (readError || typeof current?.encrypted_data !== 'string') return null

    const freshData = await decryptCredentialAsync(current.encrypted_data) as Record<string, unknown>
    const currentExpiry = parseCredentialExpiry(current.token_expires_at) ?? parseCredentialExpiry(freshData.expires_at)
    if (currentExpiry && currentExpiry > Date.now() + REFRESH_WINDOW_MS) return { expiresAt: currentExpiry, refreshed: false }

    const freshRefreshToken = typeof freshData.refresh_token === 'string'
      ? freshData.refresh_token
      : typeof freshData.refreshToken === 'string'
        ? freshData.refreshToken
        : refreshToken
    const tokens = await refreshAccessToken(provider, freshRefreshToken)
    const nextExpiry = Date.now() + Math.max(0, tokens.expiresIn) * 1000
    const nextData = {
      ...freshData,
      access_token: tokens.accessToken,
      refresh_token: tokens.refreshToken || freshRefreshToken,
      expires_at: nextExpiry,
    }
    const { error: updateError } = await supabaseAdmin
      .from(TABLES.credentials)
      .update({
        encrypted_data: encryptCredential(nextData),
        token_expires_at: new Date(nextExpiry).toISOString(),
        expiry_alert_sent_7d: false,
        expiry_alert_sent_24h: false,
        last_token_refresh_at: new Date().toISOString(),
        token_refresh_error: null,
        is_valid: true,
        last_error: null,
      })
      .eq('id', credential.id)
      .eq('project_id', credential.project_id)
    if (updateError) throw updateError

    credentialCache.clear()
    await emitCredentialRotated({
      orgId,
      projectId: credential.project_id,
      credentialId: credential.id,
      integrationId: credential.integration_id,
    })
    logger.info({ credentialId: credential.id, integrationId: credential.integration_id }, 'OAuth token proactively refreshed')
    return { expiresAt: nextExpiry, refreshed: true }
  } catch (error) {
    const message = sanitizeErrorMessage(error instanceof Error ? error.message : 'OAuth token refresh failed').slice(0, 500)
    await supabaseAdmin
      .from(TABLES.credentials)
      .update({ token_refresh_error: message })
      .eq('id', credential.id)
      .eq('project_id', credential.project_id)
    logger.warn({ credentialId: credential.id, integrationId: credential.integration_id, error: message }, 'OAuth token proactive refresh failed')
    return null
  } finally {
    try {
      await supabaseAdmin.rpc('release_credential_refresh_lock', {
        p_credential_id: credential.id,
        p_owner_id: ownerId,
      })
    } catch {
      // The lock expires automatically if release cannot reach the database.
    }
  }
}

async function runTokenHealthSweepInternal(): Promise<{ checked: number; refreshed: number; alerted: number }> {
  let checked = 0
  let refreshed = 0
  let alerted = 0
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data: credentials, error } = await supabaseAdmin
      .from(TABLES.credentials)
      .select('id, project_id, integration_id, name, auth_type, is_valid, encrypted_data, token_expires_at, expiry_alert_sent_7d, expiry_alert_sent_24h')
      .eq('auth_type', 'oauth2')
      .order('created_at', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1)
    if (error) {
      logger.warn({ error: error.message }, 'Token health sweep could not query credentials')
      break
    }
    if (!credentials || credentials.length === 0) break

    for (const row of credentials as TokenHealthCredential[]) {
      checked += 1
      if (typeof row.encrypted_data !== 'string' || !row.encrypted_data) continue
      try {
        const data = await decryptCredentialAsync(row.encrypted_data) as Record<string, unknown>
        let expiresAt = parseCredentialExpiry(row.token_expires_at) ?? parseCredentialExpiry(data.expires_at)
        if (!expiresAt) continue

        if (!row.token_expires_at || parseCredentialExpiry(row.token_expires_at) !== expiresAt) {
          await supabaseAdmin.from(TABLES.credentials).update({ token_expires_at: new Date(expiresAt).toISOString() }).eq('id', row.id)
        }

        const refreshToken = typeof data.refresh_token === 'string'
          ? data.refresh_token
          : typeof data.refreshToken === 'string'
            ? data.refreshToken
            : ''
        const projectResult = await supabaseAdmin
          .from(TABLES.projects)
          .select('org_id')
          .eq('id', row.project_id)
          .maybeSingle()
        const orgId = typeof projectResult.data?.org_id === 'string' ? projectResult.data.org_id : ''
        if (!orgId) continue

        if (expiresAt <= Date.now() + REFRESH_WINDOW_MS && refreshToken && !isManualReauthIntegration(row.integration_id)) {
          const refreshResult = await refreshCredentialToken(row, orgId, refreshToken)
          if (refreshResult) {
            expiresAt = refreshResult.expiresAt
            if (refreshResult.refreshed) refreshed += 1
            const { data: updated } = await supabaseAdmin
              .from(TABLES.credentials)
              .select('token_expires_at, expiry_alert_sent_7d, expiry_alert_sent_24h')
              .eq('id', row.id)
              .maybeSingle()
            row.token_expires_at = typeof updated?.token_expires_at === 'string' ? updated.token_expires_at : new Date(expiresAt).toISOString()
            row.expiry_alert_sent_7d = Boolean(updated?.expiry_alert_sent_7d)
            row.expiry_alert_sent_24h = Boolean(updated?.expiry_alert_sent_24h)
          }
        }

        const remaining = expiresAt - Date.now()
        const thresholds: Array<{ key: 'expiry_alert_sent_7d' | 'expiry_alert_sent_24h'; threshold: '7d' | '24h'; windowMs: number }> = [
          { key: 'expiry_alert_sent_7d', threshold: '7d', windowMs: ALERT_7D_MS },
          { key: 'expiry_alert_sent_24h', threshold: '24h', windowMs: ALERT_24H_MS },
        ]
        for (const item of thresholds) {
          if (remaining > item.windowMs || row[item.key]) continue
          const channels = await deliverTokenHealthAlert(row, orgId, item.threshold, expiresAt)
          if (channels.length === 0) continue
          const { error: markError } = await supabaseAdmin
            .from(TABLES.credentials)
            .update({ [item.key]: true })
            .eq('id', row.id)
            .eq('project_id', row.project_id)
          if (markError) logger.warn({ credentialId: row.id, error: markError.message }, 'Token expiry alert was sent but its flag could not be updated')
          else {
            row[item.key] = true
            alerted += 1
          }
        }
      } catch (error) {
        logger.warn({ credentialId: row.id, error: error instanceof Error ? sanitizeErrorMessage(error.message) : 'unknown' }, 'Token health check failed for credential')
      }
    }
    if (credentials.length < PAGE_SIZE) break
  }
  return { checked, refreshed, alerted }
}

export function runTokenHealthSweep(): Promise<{ checked: number; refreshed: number; alerted: number }> {
  if (sweepPromise) return sweepPromise
  sweepPromise = runTokenHealthSweepInternal().finally(() => { sweepPromise = null })
  return sweepPromise
}

export function startTokenHealthSweep(): void {
  if (sweepTimer) return
  const run = () => { void runTokenHealthSweep().catch(error => logger.warn({ error: error instanceof Error ? sanitizeErrorMessage(error.message) : 'unknown' }, 'Token health sweep failed')) }
  run()
  sweepTimer = setInterval(run, SWEEP_INTERVAL_MS)
  sweepTimer.unref?.()
}

export function stopTokenHealthSweep(): void {
  if (sweepTimer) clearInterval(sweepTimer)
  sweepTimer = undefined
}
