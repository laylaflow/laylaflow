import crypto from 'node:crypto'
import { gateAiModel, gateEmbeddingModel } from '../ai-model-gate'
import { reserveAiRunBudget, finalizeAiRunBudget, extractAiUsageDetails } from '../ai-budget'
import { normalizeAiModelId } from '../ai-models'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { assertLoopbackHttpUrl, UnsafeUrlError } from '@/lib/url-safety'
import { safeFetch } from '@/lib/safe-fetch'
import { findUnsafeHeaderField } from '@/lib/mime-headers'
import { getCustomConnectorPathParameters, resolveCustomConnectorTarget } from '@/services/custom-connector-url'
import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedData, readBoundedJson } from '@/services/http-utils'
import { platformCredentialsAllowed, providerRequestIds, stableActionKey } from './shared'
import { runGuardedProviderWrite, type GuardLedger } from './guarded-provider-write'
import type { NodeExecutor, NodeExecutorInput, NodeExecutorOutput } from './types'
import { claimMessagingSend, releaseMessagingSend, SEND_ALREADY_ATTEMPTED_MESSAGE, SEND_GUARD_UNAVAILABLE_MESSAGE } from '../messaging-send-claim'

/**
 * Reserve one messaging send for this execution node before the provider call.
 * A repeat of the same node in the same execution is refused, so a retry after
 * an ambiguous failure cannot deliver the message twice.
 */
async function guardMessagingSend(
  executionId: string | undefined,
  nodeId: string,
  provider: string,
  start: number,
): Promise<{ actionKey?: string; refusal?: NodeExecutorOutput }> {
  // Messaging writes must never bypass the send-once guard. Without a durable
  // execution identity there is no stable action key, so fail before dispatch.
  const actionKey = stableActionKey(executionId, nodeId, provider)
  if (!executionId || !actionKey) {
    return {
      refusal: {
        output: {},
        error: {
          message: 'A workflow run ID is required before this message can be sent.',
          code: 'MESSAGING_EXECUTION_ID_REQUIRED',
          retryable: false,
        },
        durationMs: Date.now() - start,
      },
    }
  }
  const claim = await claimMessagingSend({ actionKey, provider, executionId, nodeId })
  if (claim.status === 'claimed') return { actionKey }
  if (claim.status === 'duplicate') {
    return { refusal: { output: {}, error: { message: SEND_ALREADY_ATTEMPTED_MESSAGE, code: 'SEND_ALREADY_ATTEMPTED', retryable: false }, durationMs: Date.now() - start } }
  }
  return { refusal: { output: {}, error: { message: SEND_GUARD_UNAVAILABLE_MESSAGE, code: 'SEND_GUARD_UNAVAILABLE', retryable: false }, durationMs: Date.now() - start } }
}

function stableActionUuid(executionId: string | undefined, nodeId: string, provider: string): string | undefined {
  const key = stableActionKey(executionId, nodeId, provider)
  if (!key) return undefined
  const hex = crypto.createHash('sha256').update(key).digest('hex').slice(0, 32).split('')
  hex[12] = '5'
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  const value = hex.join('')
  return `${value.slice(0,8)}-${value.slice(8,12)}-${value.slice(12,16)}-${value.slice(16,20)}-${value.slice(20)}`
}

export const slackMessageExecutor: NodeExecutor = {
  type: 'slack_message',
  async execute({ node, credentialVault, signal, executionId }) {
    const { channel, text, blocks } = node.data as Record<string, unknown>
    const start = Date.now()

    // An explicitly selected credential must belong to Slack; never send a
    // token from another provider to Slack or silently fall back on bad IDs.
    const credentialSelected = Boolean(node.data.credentialId || node.data.credential_id)
    const vault = credentialVault as Record<string, unknown> | undefined
    if (credentialSelected && (vault?.__integrationId !== 'slack' || vault?.__authType !== 'oauth2')) {
      return { output: {}, error: { message: 'Select a project Slack OAuth2 credential', code: 'INVALID_SLACK_CREDENTIAL', retryable: false }, durationMs: 0 }
    }
    const botToken = credentialSelected ? String(vault?.bot_token || vault?.access_token || vault?.token || '') : (platformCredentialsAllowed() ? String(process.env.SLACK_BOT_TOKEN || '') : '')

    if (!botToken) {
      return {
        output: {},
        error: { message: 'Slack bot token not configured. Attach a Slack OAuth2 credential to this node.', code: 'MISSING_CREDENTIALS', retryable: false },
        durationMs: Date.now() - start,
      }
    }

    const guard = await guardMessagingSend(executionId, node.id, 'slack.chat.postMessage', start)
    if (guard.refusal) return guard.refusal

    try {
      const body: Record<string, unknown> = { channel: String(channel) }
      // Slack supports client_msg_id for message deduplication. Stable across
      // worker re-entry; never use the ephemeral node-execution row ID.
      const clientMsgId = stableActionUuid(executionId, node.id, 'slack.chat.postMessage')
      if (clientMsgId) body.client_msg_id = clientMsgId
      if (blocks && Array.isArray(blocks)) {
        body.blocks = blocks
      } else {
        body.text = String(text || '')
      }

      const response = await fetchWithoutRedirects('https://slack.com/api/chat.postMessage', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${botToken}`,
        },
        body: JSON.stringify(body),
        signal: signal ?? AbortSignal.timeout(15000),
      })

      // Classify HTTP-level provider verdicts before parsing the body. A 429 is
      // an explicit rejection and may safely release the send claim; a 5xx can
      // happen after Slack accepted the message, so it must remain ambiguous.
      if (response.status === 429) {
        if (guard.actionKey) await releaseMessagingSend(guard.actionKey, 'slack.chat.postMessage')
        return {
          output: {},
          error: { message: 'Slack is rate limiting this channel. Wait a moment and try again.', code: 'PROVIDER_RATE_LIMITED', retryable: true },
          durationMs: Date.now() - start,
        }
      }
      if (response.status >= 500) {
        return {
          output: {},
          error: { message: 'Slack returned a server error after the send request; the message may have been posted. Reconcile the channel before retrying.', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false },
          durationMs: Date.now() - start,
        }
      }

      const data = await readBoundedJson(response)

      if (!data.ok) {
        // Slack's in-band `ratelimited` verdict is also an explicit rejection.
        const rateLimited = data.error === 'ratelimited' || data.error === 'rate_limited'
        if (rateLimited && guard.actionKey) await releaseMessagingSend(guard.actionKey, 'slack.chat.postMessage')
        return {
          output: {},
          error: rateLimited
            ? { message: 'Slack is rate limiting this channel. Wait a moment and try again.', code: 'PROVIDER_RATE_LIMITED', retryable: true }
            : { message: `Slack API error: ${data.error || 'Unknown error'}`, code: 'SLACK_API_ERROR', retryable: false },
          durationMs: Date.now() - start,
        }
      }

      return {
        output: {
          messageId: data.ts,
          // Alias kept for saved workflows that read {{slack.messageTs}} (the catalog has always offered it).
          messageTs: data.ts,
          channelId: data.channel,
          sent: true,
          ...(blocks ? { blocks } : { text: String(text) }),
        },
        durationMs: Date.now() - start,
      }
    } catch {
      return {
        output: {},
        error: { message: 'Slack did not return a definitive response. The message may have been posted; reconcile the channel before retrying.', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false },
        durationMs: Date.now() - start,
      }
    }
  },
}

export const whatsappMessageExecutor: NodeExecutor = {
  type: 'whatsapp_message',
  async execute({ node, credentialVault, signal, executionId }) {
    const { to, from, body: messageBody } = node.data as Record<string, unknown>
    const start = Date.now()

    // Twilio uses Account SID + Auth Token. The credential vault stores this
    // as either basic_auth (username/password = SID/Token) or api_key (a single
    // string shaped "SID:Token", the same shape the connector itself accepts).
    const credentialSelected = Boolean(node.data.credentialId || node.data.credential_id)
    const vault = credentialVault as Record<string, unknown> | undefined
    if (credentialSelected && vault?.__integrationId !== 'twilio') {
      return { output: {}, error: { message: 'Select a project Twilio credential', code: 'INVALID_TWILIO_CREDENTIAL', retryable: false }, durationMs: 0 }
    }

    let sid = ''
    let token = ''
    if (vault) {
      if (vault.__authType === 'basic_auth') {
        sid = String(vault.username || '')
        token = String(vault.password || '')
      } else if (vault.__authType === 'api_key') {
        const raw = String(vault.api_key || vault.apiKey || '')
        const separator = raw.indexOf(':')
        if (separator > 0) { sid = raw.slice(0, separator); token = raw.slice(separator + 1) }
      }
    }
    // No platform fallback: Twilio is a paid provider and per-tenant credentials
    // are the only safe option for a multi-customer deployment.
    if (!sid || !token) {
      return {
        output: {},
        error: { message: 'Twilio credentials not configured. Attach a Twilio credential (Account SID as username, Auth Token as password) to this node.', code: 'MISSING_CREDENTIALS', retryable: false },
        durationMs: Date.now() - start,
      }
    }
    if (!to || !from || !messageBody) {
      return {
        output: {},
        error: { message: 'WhatsApp node requires to, from, and body. Set them in the panel or via an upstream step.', code: 'WHATSAPP_CONFIG', retryable: false },
        durationMs: Date.now() - start,
      }
    }

    // Same Twilio WhatsApp API as the connector: the /Messages.json endpoint with
    // the whatsapp: prefix on To and From. We normalise here so the canvas can
    // accept either "whatsapp:+1555..." or a bare "+1555...".
    const normaliseWhatsapp = (value: unknown) => {
      const s = String(value).trim()
      return s.startsWith('whatsapp:') ? s : `whatsapp:${s}`
    }
    const url = `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`
    const formBody = new URLSearchParams({
      To: normaliseWhatsapp(to),
      From: normaliseWhatsapp(from),
      Body: String(messageBody),
    })

    const guard = await guardMessagingSend(executionId, node.id, 'twilio.messages.create', start)
    if (guard.refusal) return guard.refusal

    try {
      const response = await fetchWithoutRedirects(url, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${btoa(`${sid}:${token}`)}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: formBody.toString(),
        signal: signal ?? AbortSignal.timeout(30000),
      })
      const data = await readBoundedJson(response)
      if (!response.ok) {
        const msg = (data as Record<string, unknown>)?.message as string
        const code = String((data as Record<string, unknown>)?.code || '')
        // A 429 is the provider refusing the request before it ran, so it carries the
        // shared rejected code and the automatic retry layer handles the wait. Other
        // Twilio errors keep their own verdict: 5xx stays ambiguous (the message may
        // have been accepted), auth and content errors are permanent.
        if (response.status === 429) {
          if (guard.actionKey) await releaseMessagingSend(guard.actionKey, 'twilio.messages.create')
          return {
            output: {},
            error: { message: msg || 'Twilio WhatsApp is rate limiting sends. Wait a moment and try again.', code: 'PROVIDER_RATE_LIMITED', retryable: true },
            durationMs: Date.now() - start,
          }
        }
        return {
          output: {},
          error: response.status >= 500
            ? { message: 'Twilio returned a server error after the send request; the message may already be queued. Reconcile in Twilio before retrying.', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false }
            : { message: msg || `Twilio WhatsApp API error ${response.status}`, code: `TWILIO_WHATSAPP_${code || response.status}`, retryable: false },
          durationMs: Date.now() - start,
        }
      }
      return {
        output: {
          messageSid: data.sid,
          status: data.status,
          dateCreated: data.date_created,
          sent: true,
          to: String(to),
          from: String(from),
          body: String(messageBody),
        },
        durationMs: Date.now() - start,
      }
    } catch {
      // Twilio is the source of truth: if we never got a response we cannot
      // know whether the message was sent. Surface outcome-unknown so the
      // operator reconciles with Twilio's console before retrying.
      return {
        output: {},
        error: { message: 'Twilio did not return a definitive response. The WhatsApp message may have been queued; reconcile with the Twilio console before retrying.', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false },
        durationMs: Date.now() - start,
      }
    }
  },
}

export const gmailSendExecutor: NodeExecutor = {
  type: 'gmail_send',
  async execute({ node, credentialVault, signal, executionId }) {
    const { to, subject, body, cc, bcc, html, replyTo } = node.data as Record<string, unknown>
    const start = Date.now()

    // Gmail API requires OAuth2 access token
    const credentialSelected = Boolean(node.data.credentialId || node.data.credential_id)
    const vault = credentialVault as Record<string, unknown> | undefined
    if (credentialSelected && (vault?.__integrationId !== 'gmail' || vault?.__authType !== 'oauth2')) {
      return { output: {}, error: { message: 'Select a project Gmail OAuth2 credential', code: 'INVALID_GMAIL_CREDENTIAL', retryable: false }, durationMs: 0 }
    }
    const accessToken = String(vault?.access_token || vault?.token || '')

    if (!accessToken) {
      return {
        output: {},
        error: { message: 'Gmail OAuth2 access token not configured. Attach a Gmail OAuth2 credential to this node.', code: 'MISSING_CREDENTIALS', retryable: false },
        durationMs: Date.now() - start,
      }
    }

    // Reject line breaks in any value that is written into a MIME header. This
    // runs before the send attempt so it is a definitive, non-retryable failure.
    const unsafeHeader = findUnsafeHeaderField({
      to, cc, bcc, replyTo, from: credentialVault?.email || process.env.GMAIL_SENDER,
    })
    if (unsafeHeader) {
      return {
        output: {},
        error: { message: `Email field "${unsafeHeader}" must not contain line breaks`, code: 'INVALID_EMAIL_HEADER', retryable: false },
        durationMs: Date.now() - start,
      }
    }

    const guard = await guardMessagingSend(executionId, node.id, 'gmail.messages.send', start)
    if (guard.refusal) return guard.refusal

    try {
      // Build RFC 5322 MIME message
      const toAddr = Array.isArray(to) ? (to as string[]).join(', ') : String(to)
      const fromAddr = String(credentialVault?.email || process.env.GMAIL_SENDER || 'me')

      const boundary = `boundary_${crypto.randomUUID().replace(/-/g, '')}`
      const messageParts: string[] = []
      messageParts.push(`From: ${fromAddr}`)
      messageParts.push(`To: ${toAddr}`)
      // A stable RFC Message-ID helps downstream search/reconciliation, but
      // Gmail does not guarantee this header deduplicates sends.
      const actionKey = stableActionKey(executionId, node.id, 'gmail.messages.send')
      if (actionKey) messageParts.push(`Message-ID: <laylaflow.${actionKey}@laylaflow.invalid>`)
      if (cc) messageParts.push(`Cc: ${Array.isArray(cc) ? (cc as string[]).join(', ') : String(cc)}`)
      if (bcc) messageParts.push(`Bcc: ${Array.isArray(bcc) ? (bcc as string[]).join(', ') : String(bcc)}`)
      if (replyTo) messageParts.push(`Reply-To: ${String(replyTo)}`)
      messageParts.push(`Subject: =?utf-8?B?${Buffer.from(String(subject)).toString('base64')}?=`)
      messageParts.push('MIME-Version: 1.0')
      messageParts.push(`Content-Type: multipart/alternative; boundary=${boundary}`)
      messageParts.push('')
      messageParts.push(`--${boundary}`)
      messageParts.push('Content-Type: text/plain; charset=utf-8')
      messageParts.push('')
      messageParts.push(String(body || ''))
      if (html) {
        messageParts.push(`--${boundary}`)
        messageParts.push('Content-Type: text/html; charset=utf-8')
        messageParts.push('')
        messageParts.push(String(html))
      }
      messageParts.push(`--${boundary}--`)

      const rawMessage = messageParts.join('\r\n')
      const encodedMessage = Buffer.from(rawMessage).toString('base64url')

      const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw: encodedMessage }),
        signal: signal ?? AbortSignal.timeout(30000),
        redirect: 'manual',
      })
      if (response.status >= 300 && response.status < 400) throw new Error('Gmail redirects are not followed for authenticated requests')

      const data = await readBoundedJson(response)

      if (!response.ok) {
        if (response.status === 429) {
          if (guard.actionKey) await releaseMessagingSend(guard.actionKey, 'gmail.messages.send')
          return {
            output: {},
            error: { message: 'Gmail is rate limiting sends. Wait a moment and try again.', code: 'PROVIDER_RATE_LIMITED', retryable: true },
            durationMs: Date.now() - start,
          }
        }
        return {
          output: {},
          error: response.status >= 500
            ? { message: 'Gmail returned a server error after accepting the send request; delivery outcome may be unknown. Reconcile Sent mail using the stable Message-ID before retrying.', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false }
            : { message: `Gmail API error: ${data.error || data.message || response.status}`, code: 'GMAIL_API_ERROR', retryable: false },
          durationMs: Date.now() - start,
        }
      }

      return {
        output: {
          messageId: data.id,
          threadId: data.threadId,
          labelIds: data.labelIds,
          sent: true,
          to: toAddr,
        },
        durationMs: Date.now() - start,
      }
    } catch {
      return {
        output: {},
        error: { message: 'Gmail did not return a definitive response. The message may have been sent; reconcile Sent mail using its stable Message-ID before retrying.', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false },
        durationMs: Date.now() - start,
      }
    }
  },
}

/**
 * A custom connector write goes through the exactly-once ledger: a repeat of the same write in the same run
 * returns the recorded result, and a write whose outcome is unknown is refused until someone reconciles it.
 */
async function guardCustomConnectorWrite(input: NodeExecutorInput, operation: string, payload: unknown, ledger: GuardLedger | undefined, send: () => Promise<NodeExecutorOutput>): Promise<NodeExecutorOutput> {
  const started = Date.now()
  const guarded = await runGuardedProviderWrite({
    ledger,
    input,
    integration: 'custom_connector',
    operation,
    credentialId: String(input.node.data.connectorId || ''),
    guarded: true,
    started,
    payload,
  }, async () => {
    const out = await send()
    return { error: out.error?.message, code: out.error?.code, retryable: out.error?.retryable, data: out.output, out }
  })
  return 'refused' in guarded ? guarded.refused : guarded.result.out
}

export interface CustomConnectorRow {
  id: string
  org_id: string
  base_url: string
  auth_type: string
  operations: unknown
  status: string
}

/** Looks up one connector in one organization. Returns null when it is missing or unreadable. */
export type CustomConnectorLoader = (connectorId: string, orgId: string) => Promise<CustomConnectorRow | null>

const loadCustomConnectorFromDb: CustomConnectorLoader = async (connectorId, orgId) => {
  const { data, error } = await supabaseAdmin
    .from(TABLES.custom_connectors)
    .select('id,org_id,base_url,auth_type,operations,status')
    .eq('id', connectorId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (error || !data) return null
  return data as CustomConnectorRow
}

export function createCustomConnectorExecutor(deps: { ledger?: GuardLedger; loadConnector?: CustomConnectorLoader } = {}): NodeExecutor {
  return {
  type: 'custom_connector',
  async execute(executionInput) {
    const { node, credentialVault, context, signal, orgId, executionId } = executionInput
    const connectorId = String(node.data.connectorId || '')
    const operationKey = String(node.data.operation || '')
    if (!connectorId || !operationKey) {
      return { output: {}, error: { message: 'connectorId and operation are required', code: 'CUSTOM_CONNECTOR_CONFIG', retryable: false }, durationMs: 0 }
    }

    const connector = await (deps.loadConnector ?? loadCustomConnectorFromDb)(connectorId, String(orgId || ''))
    if (!connector || connector.status !== 'published') {
      return { output: {}, error: { message: 'Custom connector not found or unpublished', code: 'CUSTOM_CONNECTOR_NOT_FOUND', retryable: false }, durationMs: 0 }
    }

    const operations = Array.isArray(connector.operations) ? connector.operations as Array<Record<string, unknown>> : []
    const operation = operations.find(item => item.key === operationKey)
    if (!operation) return { output: {}, error: { message: 'Custom connector operation not found', code: 'CUSTOM_OPERATION_NOT_FOUND', retryable: false }, durationMs: 0 }

    const input = node.data.input && typeof node.data.input === 'object' && !Array.isArray(node.data.input)
      ? node.data.input as Record<string, unknown>
      : context
    const method = String(operation.method || 'GET').toUpperCase()
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      return { output: {}, error: { message: 'Unsupported custom connector method', code: 'CUSTOM_CONNECTOR_METHOD', retryable: false }, durationMs: 0 }
    }

    let target: string
    try { target = resolveCustomConnectorTarget(String(connector.base_url), String(operation.path || ''), input, { localAiBaseUrl: process.env.LAYLAFLOW_LOCAL_AI_BASE_URL }) }
    catch { return { output: {}, error: { message: 'Custom connector operation URL is invalid or not allowed', code: 'CUSTOM_CONNECTOR_ORIGIN', retryable: false }, durationMs: 0 } }

    const auth = credentialVault || {}
    if (connector.auth_type !== 'none' && !credentialVault) {
      return { output: {}, error: { message: 'Attach a credential to this custom connector node', code: 'CUSTOM_CONNECTOR_CREDENTIAL_REQUIRED', retryable: false }, durationMs: 0 }
    }
    if (connector.auth_type === 'none' && (node.data.credentialId || node.data.credential_id)) {
      return { output: {}, error: { message: 'This connector does not use credentials', code: 'CUSTOM_CONNECTOR_CREDENTIAL_TYPE', retryable: false }, durationMs: 0 }
    }
    if (connector.auth_type !== 'none' && auth.__authType !== connector.auth_type) {
      return { output: {}, error: { message: 'Credential authentication type does not match the custom connector', code: 'CUSTOM_CONNECTOR_CREDENTIAL_TYPE', retryable: false }, durationMs: 0 }
    }

    const headers: Record<string, string> = { Accept: 'application/json' }
    // A for_each loop runs this node once per item in one execution: the loop index keeps each item's key distinct.
    const loopSuffix = typeof context.index === 'number' ? `:loop${context.index}` : ''
    const connectorActionKey = stableActionKey(executionId, node.id, `custom:${connectorId}:${operationKey}:${method}${loopSuffix}`)
    if (connectorActionKey && ['POST', 'PUT', 'PATCH'].includes(method)) headers['Idempotency-Key'] = connectorActionKey
    if (connector.auth_type === 'api_key') {
      const key = auth.api_key || auth.apiKey
      if (!key) return { output: {}, error: { message: 'Selected credential has no API key', code: 'CUSTOM_CONNECTOR_CREDENTIAL_INVALID', retryable: false }, durationMs: 0 }
      headers['X-API-Key'] = String(key)
    } else if (connector.auth_type === 'bearer_token') {
      const token = auth.access_token || auth.token
      if (!token) return { output: {}, error: { message: 'Selected credential has no bearer token', code: 'CUSTOM_CONNECTOR_CREDENTIAL_INVALID', retryable: false }, durationMs: 0 }
      headers.Authorization = `Bearer ${String(token)}`
    } else if (connector.auth_type === 'basic_auth') {
      if (!auth.username || !auth.password) return { output: {}, error: { message: 'Selected credential requires username and password', code: 'CUSTOM_CONNECTOR_CREDENTIAL_INVALID', retryable: false }, durationMs: 0 }
      headers.Authorization = `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`
    } else if (connector.auth_type !== 'none') {
      return { output: {}, error: { message: 'Unsupported custom connector authentication type', code: 'CUSTOM_CONNECTOR_AUTH_TYPE', retryable: false }, durationMs: 0 }
    }

    const pathParameters = new Set(getCustomConnectorPathParameters(String(operation.path || '')))
    const requestInput = Object.fromEntries(Object.entries(input).filter(([key]) => !pathParameters.has(key)))
    const requestInit: RequestInit = { method, headers, signal: signal ?? AbortSignal.timeout(30000) }
    if (['GET', 'DELETE'].includes(method)) {
      const url = new URL(target)
      for (const [key, value] of Object.entries(requestInput)) {
        if (value === undefined || value === null) continue
        if (typeof value === 'object') return { output: {}, error: { message: `Query parameter ${key} must be a scalar value`, code: 'CUSTOM_CONNECTOR_QUERY_VALUE', retryable: false }, durationMs: 0 }
        url.searchParams.set(key, String(value))
      }
      if (method === 'DELETE') {
        return guardCustomConnectorWrite(executionInput, `${connectorId}:${operationKey}:${method}`, { target: url.toString(), requestInput }, deps.ledger, () => customConnectorFetch(url.toString(), requestInit))
      }
      return customConnectorFetch(url.toString(), requestInit)
    }

    const requestBody = JSON.stringify(requestInput)
    if (Buffer.byteLength(requestBody, 'utf8') > 256 * 1024) {
      return { output: {}, error: { message: 'Custom connector request body exceeds 256 KB', code: 'CUSTOM_CONNECTOR_REQUEST_TOO_LARGE', retryable: false }, durationMs: 0 }
    }
    headers['Content-Type'] = 'application/json'
    requestInit.body = requestBody
    return guardCustomConnectorWrite(executionInput, `${connectorId}:${operationKey}:${method}`, { target, requestInput }, deps.ledger, () => executeCustomConnectorAiAware(target, requestInit, requestBody, String(orgId || ''), credentialVault || {}))
  },
  }
}

export const customConnectorExecutor: NodeExecutor = createCustomConnectorExecutor()

interface CustomConnectorAiSpec { provider: 'openai' | 'anthropic' | 'gemini' | 'custom' | 'local'; format: 'openai' | 'anthropic' | 'gemini'; model: string; kind: 'completion' | 'embedding'; requestedTokens: number; estimatedInputTokens: number; maxOutputTokens: number }

async function executeCustomConnectorAiAware(target: string, requestInit: RequestInit, requestBody: string, orgId: string, credentialConfig: Record<string, unknown> = {}): Promise<NodeExecutorOutput> {
  let spec: CustomConnectorAiSpec | null = null
  try {
    const url = new URL(target)
    const body = JSON.parse(requestBody) as Record<string, unknown>
    const configuredLocalUrl = process.env.LAYLAFLOW_LOCAL_AI_BASE_URL
    const localBase = configuredLocalUrl ? assertLoopbackHttpUrl(configuredLocalUrl) : null
    const localTarget = localBase
      ? (() => {
          try {
            const candidate = assertLoopbackHttpUrl(target)
            const basePath = localBase.pathname.replace(/\/+$/, '')
            return candidate.origin === localBase.origin
              && (candidate.pathname === basePath || candidate.pathname.startsWith(`${basePath}/`))
          } catch { return false }
        })()
      : false
    const openAiEmbedding = /\/embeddings\/?$/.test(url.pathname) && body.input !== undefined
    const openAiCompletion = /\/chat\/completions\/?$/.test(url.pathname) && Array.isArray(body.messages)
    if (openAiEmbedding || openAiCompletion) {
      const provider: CustomConnectorAiSpec['provider'] = localTarget ? 'local' : url.hostname === 'api.openai.com' ? 'openai' : 'custom'
      if (openAiEmbedding) {
        const chars = JSON.stringify(body.input ?? '').length
        const estimatedInputTokens = Math.max(1, Math.ceil(chars * 1.5))
        spec = { provider, format: 'openai', model: String(body.model || 'text-embedding-3-small'), kind: 'embedding', requestedTokens: estimatedInputTokens, estimatedInputTokens, maxOutputTokens: 0 }
      } else {
        const chars = JSON.stringify(body.messages ?? []).length
        const tokenField = body.max_completion_tokens !== undefined ? 'max_completion_tokens' : 'max_tokens'
        const maxTokens = body[tokenField] === undefined ? 2048 : Number(body[tokenField])
        if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 128_000) return { output: {}, error: { message: 'AI output-token limit must be an integer between 1 and 128000', code: 'AI_BUDGET_REQUEST_TOO_LARGE', retryable: false }, durationMs: 0 }
        if (body.max_tokens === undefined && body.max_completion_tokens === undefined) { body.max_tokens = maxTokens; requestBody = JSON.stringify(body); requestInit.body = requestBody }
        const normalizedModel = provider === 'openai' ? normalizeAiModelId('openai', String(body.model || 'gpt-4o')) : String(body.model)
        if (normalizedModel !== body.model) { body.model = normalizedModel; requestBody = JSON.stringify(body); requestInit.body = requestBody }
        const estimatedInputTokens = Math.max(1, Math.ceil(chars / 3))
        spec = { provider, format: 'openai', model: normalizedModel, kind: 'completion', requestedTokens: estimatedInputTokens + maxTokens, estimatedInputTokens, maxOutputTokens: maxTokens }
      }
    } else if (url.hostname === 'generativelanguage.googleapis.com'
      && /\/models\/[^/]+:generateContent$/.test(url.pathname)
      && Array.isArray(body.contents)) {
      const modelMatch = url.pathname.match(/\/models\/([^/:]+):generateContent$/)
      const model = modelMatch ? decodeURIComponent(modelMatch[1]) : ''
      const generationConfig = body.generationConfig && typeof body.generationConfig === 'object' && !Array.isArray(body.generationConfig)
        ? body.generationConfig as Record<string, unknown>
        : {}
      const maxTokens = generationConfig.maxOutputTokens === undefined ? 2048 : Number(generationConfig.maxOutputTokens)
      if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 128_000) return { output: {}, error: { message: 'Gemini maxOutputTokens must be an integer between 1 and 128000', code: 'AI_BUDGET_REQUEST_TOO_LARGE', retryable: false }, durationMs: 0 }
      if (generationConfig.maxOutputTokens === undefined) generationConfig.maxOutputTokens = maxTokens
      body.generationConfig = generationConfig
      requestBody = JSON.stringify(body)
      requestInit.body = requestBody
      const chars = JSON.stringify({ systemInstruction: body.systemInstruction ?? '', contents: body.contents }).length
      const estimatedInputTokens = Math.max(1, Math.ceil(chars / 3))
      spec = { provider: 'gemini', format: 'gemini', model, kind: 'completion', requestedTokens: estimatedInputTokens + maxTokens, estimatedInputTokens, maxOutputTokens: maxTokens }
    } else if (url.hostname === 'api.anthropic.com' && /\/messages\/?$/.test(url.pathname)) {
      const chars = JSON.stringify({ system: body.system ?? '', messages: body.messages ?? [] }).length
      const maxTokens = body.max_tokens === undefined ? 2048 : Number(body.max_tokens)
      if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 128_000) return { output: {}, error: { message: 'AI max_tokens must be an integer between 1 and 128000', code: 'AI_BUDGET_REQUEST_TOO_LARGE', retryable: false }, durationMs: 0 }
      if (body.max_tokens === undefined) { body.max_tokens = maxTokens; requestBody = JSON.stringify(body); requestInit.body = requestBody }
      const normalizedModel = normalizeAiModelId('anthropic', String(body.model || 'claude-sonnet-5-5'))
      if (normalizedModel !== body.model) body.model = normalizedModel
      // Current Claude models reject temperature/top_p/top_k; strip them from
      // legacy custom connector request templates.
      delete body.temperature
      delete body.top_p
      delete body.top_k
      requestBody = JSON.stringify(body)
      requestInit.body = requestBody
      const estimatedInputTokens = Math.max(1, Math.ceil(chars / 3))
      spec = { provider: 'anthropic', format: 'anthropic', model: normalizedModel, kind: 'completion', requestedTokens: estimatedInputTokens + maxTokens, estimatedInputTokens, maxOutputTokens: maxTokens }
    }
  } catch {
    // The normal bounded HTTP response path will report malformed request data.
  }
  if (!spec) return customConnectorFetch(target, requestInit)
  if (!orgId) return { output: {}, error: { message: 'AI custom-connector requests require organization budget context', code: 'AI_BUDGET_CONTEXT_REQUIRED', retryable: false }, durationMs: 0 }
  if (spec.requestedTokens > 327680) return { output: {}, error: { message: 'AI custom-connector request exceeds the metered request limit; split the input', code: 'AI_BUDGET_REQUEST_TOO_LARGE', retryable: false }, durationMs: 0 }

  const runId = `custom-connector-ai:${crypto.randomUUID()}`
  // Org model policy. A 'custom' provider cannot be allowlisted or priced, so a policy refuses it.
  {
    const gate = spec.kind === 'completion'
      ? await gateAiModel({ orgId, provider: spec.provider, model: spec.model, estimatedInputTokens: spec.estimatedInputTokens, maxOutputTokens: spec.maxOutputTokens, task: 'workflow' })
      : await gateEmbeddingModel({ orgId, provider: spec.provider, model: spec.model, estimatedTokens: spec.requestedTokens })
    if (!gate.ok) return { output: {}, error: { message: gate.message, code: gate.code, retryable: false }, durationMs: 0 }
  }
  try {
    const reservation = await reserveAiRunBudget(orgId, runId, spec.requestedTokens, {
      operation: 'custom_connector_ai', provider: spec.provider, model: spec.model,
    })
    if (!reservation.allowed) return { output: {}, error: { message: reservation.message ?? 'Organization daily AI token budget exceeded', code: reservation.reason === 'monthly_plan' ? 'AI_PLAN_LIMIT_REACHED' : 'AI_DAILY_BUDGET_EXCEEDED', retryable: false }, durationMs: 0 }
  } catch {
    return { output: {}, error: { message: 'AI usage budget is unavailable; provider request was blocked', code: 'AI_BUDGET_UNAVAILABLE', retryable: false }, durationMs: 0 }
  }

  const result = await customConnectorFetch(target, requestInit, spec.provider === 'local')
  if (result.error) {
    try { await finalizeAiRunBudget(orgId, runId, spec.requestedTokens, 'failed') } catch { /* retain the reservation on ambiguous failure */ }
    return result
  }
  const responseData = result.output.data && typeof result.output.data === 'object' && !Array.isArray(result.output.data)
    ? result.output.data as Record<string, unknown>
    : {}
  const usage = responseData.usage && typeof responseData.usage === 'object' && !Array.isArray(responseData.usage)
    ? responseData.usage as Record<string, unknown>
    : {}
  const providerIds = Array.isArray(result.output.providerRequestIds)
    ? result.output.providerRequestIds.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200 && !/[\u0000-\u001f\u007f]/.test(id))
    : typeof responseData.id === 'string' && responseData.id.length > 0 && responseData.id.length <= 200 && !/[\u0000-\u001f\u007f]/.test(responseData.id) ? [responseData.id] : []
  const embedding = spec.kind === 'embedding'
  const geminiUsage = responseData.usageMetadata && typeof responseData.usageMetadata === 'object' && !Array.isArray(responseData.usageMetadata)
    ? responseData.usageMetadata as Record<string, unknown>
    : {}
  const rawInput = embedding
    ? (usage.total_tokens ?? usage.prompt_tokens)
    : spec.format === 'anthropic'
      ? usage.input_tokens
      : spec.format === 'gemini'
        ? geminiUsage.promptTokenCount
        : usage.prompt_tokens
  const readGeminiCounter = (value: unknown): number | null => {
    const parsed = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
  }
  const geminiCandidates = spec.format === 'gemini' ? readGeminiCounter(geminiUsage.candidatesTokenCount) : null
  const geminiThoughts = spec.format === 'gemini' ? readGeminiCounter(geminiUsage.thoughtsTokenCount ?? 0) : null
  const geminiCacheRead = spec.format === 'gemini' ? readGeminiCounter(geminiUsage.cachedContentTokenCount ?? 0) : null
  const geminiInput = spec.format === 'gemini' ? readGeminiCounter(rawInput) : null
  const geminiTotal = spec.format === 'gemini' ? readGeminiCounter(geminiUsage.totalTokenCount) : null
  const geminiUsageValid = spec.format !== 'gemini' || (
    geminiInput !== null && geminiCandidates !== null && geminiThoughts !== null && geminiCacheRead !== null &&
    (geminiTotal === null || BigInt(geminiTotal) === BigInt(geminiInput) + BigInt(geminiCandidates) + BigInt(geminiThoughts)) &&
    geminiCacheRead <= geminiInput
  )
  const rawOutput = embedding
    ? 0
    : spec.format === 'anthropic'
      ? usage.output_tokens
      : spec.format === 'gemini'
        ? (geminiUsageValid ? Number(BigInt(geminiCandidates || 0) + BigInt(geminiThoughts || 0)) : undefined)
        : usage.completion_tokens
  const inputTokens = Number(rawInput)
  const outputTokens = Number(rawOutput)
  const usageReported = rawInput !== undefined && rawInput !== null && Number.isSafeInteger(inputTokens) && inputTokens >= 0 && Number.isSafeInteger(outputTokens) && outputTokens >= 0 && geminiUsageValid
  const normalizedUsage = spec.format === 'gemini'
    ? { ...usage, prompt_tokens: rawInput, completion_tokens: rawOutput, cacheReadInputTokens: geminiCacheRead, usageReported }
    : usage
  const cacheDetails = extractAiUsageDetails({
    ...responseData,
    ...result.output,
    provider: spec.provider,
    allowServerPricingScopeFallback: false,
    trustedPricingRegion: credentialConfig.trustedPricingRegion,
    trustedPricingTier: credentialConfig.trustedPricingTier,
    trustedPricingRateType: credentialConfig.trustedPricingRateType,
    usage: normalizedUsage,
  })
  const cacheRead = cacheDetails.cacheReadInputTokens || 0
  const cacheWrite5m = cacheDetails.cacheWrite5mInputTokens || 0
  const cacheWrite1h = cacheDetails.cacheWrite1hInputTokens || 0
  const cacheWrite30m = cacheDetails.cacheWrite30mInputTokens || 0
  const cacheWrite12h = cacheDetails.cacheWrite12hInputTokens || 0
  // Validate the full metered total exactly; individually safe counters can
  // still overflow Number's integer precision when added together.
  const reportedTokenTotal = usageReported
    ? BigInt(inputTokens) + BigInt(outputTokens) + BigInt(spec.format === 'anthropic' ? cacheRead : 0) + BigInt(spec.format === 'anthropic' ? cacheWrite5m : 0) + BigInt(spec.format === 'anthropic' ? cacheWrite1h : 0) + 0n
    : null
  const finalUsageReported = usageReported && cacheDetails.usageReported !== false && reportedTokenTotal !== null && reportedTokenTotal <= BigInt(Number.MAX_SAFE_INTEGER)
  const actualTokens = finalUsageReported ? Number(reportedTokenTotal) : spec.requestedTokens
  try {
    await finalizeAiRunBudget(orgId, runId, actualTokens, 'completed', {
      inputTokens: finalUsageReported ? inputTokens : null,
      outputTokens: finalUsageReported ? outputTokens : null,
      cacheReadInputTokens: cacheRead,
      cacheWrite5mInputTokens: cacheWrite5m,
      cacheWrite1hInputTokens: cacheWrite1h,
      cacheWrite30mInputTokens: cacheWrite30m,
      cacheWrite12hInputTokens: cacheWrite12h,
      usageReported: finalUsageReported,
      providerRequestIds: providerIds,
      pricingRegion: cacheDetails.pricingRegion,
      pricingTier: cacheDetails.pricingTier,
      pricingRateType: cacheDetails.pricingRateType,
      allowServerPricingScopeFallback: false,
    })
  } catch {
    return { output: {}, error: { message: 'AI provider completed but usage finalization failed; do not retry automatically', code: 'AI_USAGE_FINALIZATION_FAILED', retryable: false }, durationMs: result.durationMs }
  }
  return result
}

async function customConnectorFetch(url: string, init: RequestInit, allowLocalAiLoopback = false): Promise<NodeExecutorOutput> {
  const start = Date.now()
  try {
    const method = String(init.method || 'GET').toUpperCase()
    const isWrite = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)
    // A blocked target is a definitive, non-retryable failure (nothing was sent), not an
    // "outcome unknown" write. safeFetch connects to the IP it validated (no DNS rebinding).
    let response: Response
    try { response = await safeFetch(url, init, allowLocalAiLoopback ? { allowHttp: true, allowPrivate: true } : {}) }
    catch (err) {
      if (err instanceof UnsafeUrlError) return { output: {}, error: { message: 'Custom connector target is not allowed', code: 'UNSAFE_URL', retryable: false }, durationMs: Date.now()-start }
      throw err
    }
    if (response.status >= 300 && response.status < 400) return {
      output: {},
      error: isWrite
        ? { message: 'Custom connector write returned a redirect without a definitive action result; the external outcome may be unknown. Reconcile the target system before retrying.', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false }
        : { message: 'Custom connector redirects are not followed for authenticated requests', code: 'CUSTOM_CONNECTOR_REDIRECT', retryable: false },
      durationMs: Date.now()-start,
    }
    const data = await readBoundedData(response)
    if (!response.ok) {
      if (isWrite && response.status >= 500) return { output: {}, error: { message: 'Custom connector returned a server error for a write operation; provider outcome may be unknown. Reconcile the target system before retrying.', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false }, durationMs: Date.now()-start }
      // A 429 is the provider refusing the request before it ran — carry the shared
      // rejected code so the automatic retry layer handles the wait for reads and writes alike.
      if (response.status === 429) return { output: {}, error: { message: 'The provider is rate limiting this operation. Wait a moment and try again.', code: 'PROVIDER_RATE_LIMITED', retryable: true }, durationMs: Date.now()-start }
      return { output: {}, error: { message: `Custom connector request failed (${response.status})`, code: 'CUSTOM_CONNECTOR_HTTP_ERROR', retryable: !isWrite && response.status>=500 }, durationMs: Date.now()-start }
    }
    const requestIds = data && typeof data === 'object' && !Array.isArray(data) ? providerRequestIds(data as Record<string, unknown>, response) : providerRequestIds({}, response)
    return { output: { status: response.status, data, ...(requestIds.length ? { providerRequestIds: requestIds } : {}) }, durationMs: Date.now()-start }
  } catch (error) {
    const method = String(init.method || 'GET').toUpperCase()
    const isWrite = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)
    return { output: {}, error: isWrite
      ? { message: 'Custom connector did not return a definitive response for a write operation. The side effect may have completed; reconcile the target system before retrying.', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false }
      : { message: error instanceof Error ? error.message : 'Custom connector request failed', code: 'CUSTOM_CONNECTOR_ERROR', retryable: true }, durationMs: Date.now()-start }
  }
}
