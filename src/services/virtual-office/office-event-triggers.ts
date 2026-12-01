// Office App-event triggers: keeps office_event_trigger_state in step with the trigger_event nodes
// in the graph, then polls the ones that are due and starts a run for each new event.
// Called by the execution worker every 30s. Several workers can run it at once:
// claim_due_office_event_triggers() hands each due node to exactly one.
//
// The providers are the canvas event-trigger providers. The first poll of a node records a baseline and
// starts nothing; after that every new event starts one run at this node, once (a replay is recognised
// by the office intake-event ledger). The cursor advances one event at a time, so a crash never loses
// or repeats an event.

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { loadFreshCredentialData, pickConnectorCredentialFields } from '@/services/integration-manager'
import type { ConnectorContext } from '@/services/connectors/types'
import { CREDENTIALLESS_EVENT_TRIGGER_PROVIDERS, EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { EVENT_TRIGGER_MAX_CONSECUTIVE_FAILURES, EVENT_TRIGGER_MAX_EVENTS_PER_POLL, EVENT_TRIGGER_POLL_TIMEOUT_MS, backoffDelaySeconds, isUsableEventId, sanitizeLastError, truncateEventPayload } from '@/services/event-triggers/helpers'
import { EventTriggerPollError, isCredentiallessEventTrigger, isEventTriggerIntegration, type EventTriggerProvider } from '@/services/event-triggers/types'
import { eventConfigHash, subjectForEvent } from './office-event-helpers'
import { attachRunToIntakeEvent, claimIntakeEvent, releaseIntakeEvent } from './office-intake-guard'
import { OfficeRunError } from './office-runs'
import { executeOfficeGraphRun } from './office-node-engine'

type Row = Record<string, unknown>

/** Create, update or park a state row for every event node. */
export async function syncOfficeEventTriggers(): Promise<void> {
  const { data: nodes, error } = await supabaseAdmin
    .from(TABLES.office_workflow_nodes)
    .select('id,org_id,config')
    .eq('type', 'trigger_event')
  if (error) throw error
  const { data: states, error: stateError } = await supabaseAdmin
    .from(TABLES.office_event_trigger_state)
    .select('node_id,config_hash,poll_interval_seconds')
  if (stateError) throw stateError
  const byNode = new Map(((states as Row[] | null) || []).map(row => [String(row.node_id), row]))

  for (const node of (nodes as Row[] | null) || []) {
    const config = (node.config && typeof node.config === 'object' ? node.config : {}) as Row
    const integration = String(config.integration || '')
    const hash = eventConfigHash(config)
    const interval = Math.min(86_400, Math.max(60, Math.trunc(Number(config.pollIntervalSeconds) || 300)))
    const existing = byNode.get(String(node.id))
    if (existing && existing.config_hash === hash) {
      if (Number(existing.poll_interval_seconds) !== interval) {
        await supabaseAdmin.from(TABLES.office_event_trigger_state).update({ poll_interval_seconds: interval, updated_at: new Date().toISOString() }).eq('node_id', String(node.id))
      }
      continue
    }
    // A new or changed definition is a new meaning of "new": start again from a baseline.
    const { error: upsertError } = await supabaseAdmin
      .from(TABLES.office_event_trigger_state)
      .upsert({
        node_id: String(node.id),
        org_id: String(node.org_id),
        integration: integration.slice(0, 64),
        config_hash: hash,
        cursor: null,
        poll_interval_seconds: interval,
        next_poll_at: isEventTriggerIntegration(integration) ? new Date().toISOString() : null,
        last_error: null,
        consecutive_failures: 0,
        claimed_at: null,
        claim_token: null,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'node_id' })
    if (upsertError) logger.error({ nodeId: node.id, error: upsertError }, 'Office event trigger sync failed')
  }
}

interface Claim { nodeId: string; orgId: string; integration: string; cursor: unknown; interval: number; failures: number; token: string }

async function commit(claim: Claim, patch: Row): Promise<void> {
  const { error } = await supabaseAdmin
    .from(TABLES.office_event_trigger_state)
    .update({ ...patch, claimed_at: null, claim_token: null, updated_at: new Date().toISOString() })
    .eq('node_id', claim.nodeId)
    .eq('claim_token', claim.token)
  if (error) logger.error({ nodeId: claim.nodeId, error }, 'Office event trigger commit failed')
}

async function disable(claim: Claim, reason: string): Promise<void> {
  await commit(claim, { next_poll_at: null, last_error: sanitizeLastError(reason), last_polled_at: new Date().toISOString() })
}

async function fail(claim: Claim, error: EventTriggerPollError): Promise<void> {
  if (error.kind === 'auth') return disable(claim, `Stopped: ${error.message}. Reconnect the app, then save this trigger again.`)
  const failures = claim.failures + 1
  if (failures >= EVENT_TRIGGER_MAX_CONSECUTIVE_FAILURES) return disable(claim, `Stopped after ${failures} failed checks: ${error.message}`)
  await commit(claim, {
    consecutive_failures: failures,
    last_error: sanitizeLastError(error.message),
    last_polled_at: new Date().toISOString(),
    next_poll_at: new Date(Date.now() + backoffDelaySeconds(claim.interval, failures) * 1000).toISOString(),
  })
}

/** Poll one claimed node. Exported for tests (provider injected). */
export async function pollOfficeEventTrigger(claim: Claim, providers: Partial<Record<string, EventTriggerProvider>> = EVENT_TRIGGER_PROVIDERS): Promise<void> {
  const { data: node } = await supabaseAdmin
    .from(TABLES.office_workflow_nodes)
    .select('id,org_id,type,config')
    .eq('id', claim.nodeId)
    .eq('org_id', claim.orgId)
    .maybeSingle()
  const config = ((node as Row | null)?.config && typeof (node as Row).config === 'object' ? (node as Row).config : null) as Row | null
  if (!node || (node as Row).type !== 'trigger_event' || !config) return disable(claim, 'The trigger is no longer in the office graph.')

  const integration = String(config.integration || '')
  if (!isEventTriggerIntegration(integration)) return disable(claim, 'The trigger has no valid app.')
  const settings = (config.config && typeof config.config === 'object' ? config.config : {}) as Row
  const warnings = validateEventTriggerConfig(integration, settings)
  if (warnings.length) return fail(claim, new EventTriggerPollError('permanent', `Trigger settings are invalid: ${warnings[0]}`))

  const credentialless = isCredentiallessEventTrigger(integration)
  let auth: ConnectorContext['auth'] = { type: 'api_key', accessToken: '', apiKey: '', botToken: '', username: '', password: '' }
  if (!credentialless) {
    const credentialId = String(config.credentialId || '')
    const { data: credential } = credentialId
      ? await supabaseAdmin.from(TABLES.credentials).select('id, encrypted_data, integration_id, auth_type, is_valid, projects!inner(org_id)').eq('id', credentialId).eq('projects.org_id', claim.orgId).maybeSingle()
      : { data: null }
    if (!credential) return disable(claim, 'The saved connection was not found in this organization. Choose it again.')
    const row = credential as Row
    if (String(row.integration_id || '') !== integration) return disable(claim, `The selected connection is not a ${integration} connection.`)
    if (row.is_valid !== true) return disable(claim, 'The connection is marked invalid. Reconnect it, then save this trigger again.')
    const fresh = await loadFreshCredentialData(row as { id: unknown; auth_type: unknown; encrypted_data: unknown }, integration)
    if (!fresh.ok) {
      if (fresh.code === 'REFRESH_IN_PROGRESS' || fresh.code === 'OAUTH_REFRESH_FAILED' || fresh.code === 'OAUTH_CREDENTIAL_STATE_UPDATE_FAILED') return fail(claim, new EventTriggerPollError('server', fresh.error))
      return disable(claim, fresh.error)
    }
    const data = fresh.data
    const accessToken = typeof data.access_token === 'string' && data.access_token ? data.access_token
      : typeof data.token === 'string' && data.token ? data.token
        : typeof data.accessToken === 'string' ? data.accessToken : ''
    if (!accessToken) return disable(claim, 'The connection has no access token.')
    auth = {
      type: String(row.auth_type || 'api_key') as ConnectorContext['auth']['type'],
      accessToken,
      apiKey: String(data.api_key || data.apiKey || ''),
      botToken: String(data.bot_token || data.botToken || ''),
      username: String(data.username || ''),
      password: String(data.password || ''),
      ...pickConnectorCredentialFields(data),
    }
  }

  const provider = credentialless ? CREDENTIALLESS_EVENT_TRIGGER_PROVIDERS[integration] : providers[integration]
  if (!provider) return disable(claim, `No provider for ${integration}.`)

  let result
  try {
    result = await provider.poll({ auth, env: {}, signal: AbortSignal.timeout(EVENT_TRIGGER_POLL_TIMEOUT_MS) }, settings, claim.cursor ?? null)
  } catch (pollError) {
    return fail(claim, pollError instanceof EventTriggerPollError ? pollError : new EventTriggerPollError('server', pollError instanceof Error ? pollError.message : 'The poll failed'))
  }

  const nextPoll = () => new Date(Date.now() + claim.interval * 1000).toISOString()
  const events = (result.events || []).slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  if (!events.length) {
    return commit(claim, { cursor: result.nextCursor ?? null, next_poll_at: nextPoll(), last_polled_at: new Date().toISOString(), last_error: null, consecutive_failures: 0 })
  }

  let cursor: unknown = claim.cursor ?? null
  for (const event of events) {
    if (!isUsableEventId(event.id)) return fail(claim, new EventTriggerPollError('permanent', 'The app returned an event without a usable id.'))
    const eventKey = `event:${claim.nodeId}:${event.id}`.slice(0, 200)
    const dedupe = await claimIntakeEvent(claim.orgId, eventKey)
    if (dedupe.status === 'unavailable') break // try again next time; the cursor stays where it was
    if (dedupe.status === 'acquired') {
      const payload = truncateEventPayload(event.payload)
      try {
        const run = await executeOfficeGraphRun(claim.orgId, null, {
          subject: subjectForEvent(integration, payload),
          triggerKind: 'event',
          workflowName: `Office ${integration} event`,
          triggerNodeId: claim.nodeId,
          payload,
        })
        await attachRunToIntakeEvent(claim.orgId, eventKey, run.id)
      } catch (runError) {
        await releaseIntakeEvent(claim.orgId, eventKey)
        // A paused office, full run cap or busy desks: leave this event for the next poll.
        if (runError instanceof OfficeRunError) logger.warn({ nodeId: claim.nodeId, code: runError.code }, `Office event trigger waiting: ${runError.message}`)
        else logger.error({ nodeId: claim.nodeId, error: runError }, 'Office event trigger run failed')
        break
      }
    }
    cursor = event.cursor
    await supabaseAdmin.from(TABLES.office_event_trigger_state).update({ cursor }).eq('node_id', claim.nodeId).eq('claim_token', claim.token)
  }
  await commit(claim, { cursor, next_poll_at: nextPoll(), last_polled_at: new Date().toISOString(), last_error: null, consecutive_failures: 0 })
}

/** Poll every due event node once. */
export async function runDueOfficeEventTriggers(): Promise<void> {
  try {
    await syncOfficeEventTriggers()
  } catch (error) {
    logger.error({ error }, 'Office event trigger sync failed')
    return
  }
  const { data, error } = await supabaseAdmin.rpc('claim_due_office_event_triggers', { p_limit: 25 })
  if (error) { logger.error({ error }, 'Office event trigger claim failed'); return }
  for (const row of (data as Row[] | null) || []) {
    const claim: Claim = {
      nodeId: String(row.node_id), orgId: String(row.org_id), integration: String(row.integration),
      cursor: row.cursor ?? null, interval: Number(row.poll_interval_seconds) || 300,
      failures: Number(row.consecutive_failures) || 0, token: String(row.claim_token || ''),
    }
    try {
      await pollOfficeEventTrigger(claim)
    } catch (pollError) {
      logger.error({ nodeId: claim.nodeId, error: pollError }, 'Office event trigger poll crashed')
      await fail(claim, new EventTriggerPollError('server', 'The check failed unexpectedly'))
    }
  }
}
