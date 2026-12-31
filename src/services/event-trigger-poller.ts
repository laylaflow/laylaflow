// Event trigger poller — the polling engine on the EXISTING execution worker.
//
// There is no second scheduler or queue here: the worker calls
// runDueEventTriggers() on the same 30s cadence as runDueSchedules, and every
// execution is created through startExecution with the existing
// trigger_idempotency_key dedupe (`event:<triggerId>:<eventId>`) — reusing
// EXECUTION_ORG_MAX_RUNNING and the per-org ceiling exactly as scheduled and
// webhook runs do.
//
// Semantics (fail closed everywhere):
// - Baseline first poll: the provider records the cursor at "now" and nothing
//   fires — a new trigger never replays old history.
// - At-least-once, deduplicated: each event becomes at most one execution via
//   its idempotency key; the cursor advances only AFTER the execution was
//   created successfully, one event at a time, in order. A crash mid-batch
//   re-delivers nothing twice (idempotency key) and loses nothing (cursor
//   sits at the last delivered event).
// - Commits are fenced: every cursor/failure/disable update must present the
//   claim token the claim RPC returned; a worker that lost its claim can
//   change nothing.
// - Failures: a failed poll never advances the cursor. 429/5xx/network back
//   off exponentially (cap 1h); 401/403 and revoked/missing/mismatched
//   credentials disable immediately; 10 consecutive failures disable with a
//   clear last_error.
// - Tenant safety: the workflow, project and credential are re-verified on
//   EVERY poll — credential must belong to the trigger's project and org, be
//   valid, and match the trigger's integration. OAuth tokens are refreshed
//   through the shared loadFreshCredentialData. A deleted workflow, foreign
//   org or dead credential disables; TEMPORARY states (kill switch, plan run
//   limit, paused workflow) defer — the trigger stays enabled, cursor intact.
// - A failing startExecution is recorded (last_error, backoff, 10-strike
//   disable); the cursor never moves past an undelivered event.
// - Secrets never enter payloads, cursors, last_error or logs: providers emit
//   whitelisted fields only, payloads are truncated before becoming
//   triggerData, and last_error is sanitized.

import { isMetaOAuthKey } from '@/services/meta-oauth'
import { attachSocialEventToTriggerData } from './social-event-normalizer'
import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { isFeatureEnabledStrict, FEATURE_FLAGS } from '@/lib/feature-flags'
import { checkPlanLimit } from '@/lib/plan-limits'
import { credentialFieldPersister, hasSelfManagedOAuth, loadFreshCredentialData, pickConnectorCredentialFields } from './integration-manager'
import { SELF_MANAGED_TOKEN_MINTERS, mintSelfManagedAccessToken, type SelfManagedTokenMinterMap } from './event-triggers/self-managed-token'
import { startExecution, IdempotencyConflictError } from './execution-engine'
import type { WorkflowDefinition } from '@/lib/types'
import type { ConnectorContext } from './connectors/types'
import { CREDENTIALLESS_EVENT_TRIGGER_PROVIDERS, EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from './event-triggers'
import { isCredentiallessEventTrigger } from './event-triggers/types'
import {
  EVENT_TRIGGER_MAX_CONSECUTIVE_FAILURES,
  EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
  EVENT_TRIGGER_POLL_TIMEOUT_MS,
  backoffDelaySeconds,
  eventTriggerIdempotencyKey,
  isUsableEventId,
  sanitizeLastError,
  truncateEventPayload,
} from './event-triggers/helpers'
import {
  EventTriggerPollError,
  type EventTriggerEvent,
  type EventTriggerIntegration,
  type EventTriggerProviderMap,
} from './event-triggers/types'

/** How often the worker sweeps due event triggers (mirrors the schedule scan cadence). */
export const EVENT_TRIGGER_SCAN_INTERVAL_MS = 30_000
/** Bounded sweep: at most this many triggers are claimed per pass. */
export const EVENT_TRIGGER_CLAIM_BATCH = 25

interface ClaimedTrigger {
  id: string
  workflow_id: string
  org_id: string
  node_id: string
  integration: EventTriggerIntegration
  event: EventTriggerEvent
  credential_id: string | null
  config: Record<string, unknown>
  poll_interval_seconds: number
  cursor: unknown
  consecutive_failures: number
  claim_token: string
}

interface PollCommitFields {
  cursor?: unknown
  next_poll_at?: string | null
  last_polled_at?: string
  last_error?: string | null
  consecutive_failures?: number
  enabled?: boolean
  claimed_at?: null
  claimed_for?: null
  claim_token?: null
}

/** Both canvas nodes that own a polling trigger row: the generic event trigger and the RSS feed trigger. */
function isEventTriggerNodeType(type: unknown): boolean {
  return type === 'event_trigger' || type === 'rss_trigger'
}

export interface RunDueEventTriggersOptions {
  /** Injectable credentialed provider map (tests); defaults to the real providers. */
  providers?: EventTriggerProviderMap
  /** Injectable credentialless provider map (tests); defaults to the registered RSS provider. */
  credentiallessProviders?: EventTriggerProviderMap
  /** Claim batch size override (tests). */
  limit?: number
  /** Execution starter override (tests); defaults to the real startExecution. */
  startExecutionFn?: typeof startExecution
  /** Injectable access-token exchanges for bring-your-own-app credentials (tests); defaults to the registered minters. */
  tokenMinters?: SelfManagedTokenMinterMap
}

/**
 * One sweep pass: claim due triggers, poll each, deliver events.
 * Mirrors runDueSchedules' error philosophy — a thrown lookup error keeps the
 * claim for the 5-minute recovery path; provider failures back off or disable.
 */
export async function runDueEventTriggers(options: RunDueEventTriggersOptions = {}): Promise<void> {
  const providers = options.providers ?? EVENT_TRIGGER_PROVIDERS
  const credentiallessProviders = options.credentiallessProviders ?? CREDENTIALLESS_EVENT_TRIGGER_PROVIDERS
  const startExecutionFn = options.startExecutionFn ?? startExecution
  const tokenMinters = options.tokenMinters ?? SELF_MANAGED_TOKEN_MINTERS
  const { data, error } = await supabaseAdmin.rpc('claim_due_event_triggers', { p_limit: options.limit ?? EVENT_TRIGGER_CLAIM_BATCH })
  if (error) {
    logger.error({ error }, 'Event trigger claim failed')
    return
  }
  for (const raw of data || []) {
    const trigger = raw as unknown as ClaimedTrigger
    try {
      await processClaimedTrigger(trigger, providers, startExecutionFn, tokenMinters, credentiallessProviders)
    } catch (pollError) {
      // Transient infrastructure failure while delivering: keep the claim
      // intact so the recovery path re-claims it after five minutes. Nothing
      // was lost — the cursor was never advanced past undelivered events.
      logger.error({ triggerId: trigger.id, error: pollError }, 'Event trigger poll crashed; preserving claim for recovery')
    }
  }
}

async function commitTrigger(trigger: ClaimedTrigger, patch: PollCommitFields): Promise<boolean> {
  // count:'exact' is what makes the fencing check honest: a stale worker's
  // update matches zero rows and must be told so. Without the count, a real
  // PostgREST update would return null data and every commit would look lost.
  const { error, count } = await supabaseAdmin
    .from(TABLES.workflow_event_triggers)
    .update({ ...patch, updated_at: new Date().toISOString() }, { count: 'exact' })
    .eq('id', trigger.id)
    .eq('org_id', trigger.org_id)
    .eq('claim_token', trigger.claim_token)
  if (error) {
    logger.error({ triggerId: trigger.id, error }, 'Event trigger commit failed; claim will be recovered')
    return false
  }
  // A fenced commit matched zero rows only when the claim was already lost
  // (another worker recovered it); the stale worker must stop immediately.
  return typeof count === 'number' ? count > 0 : true
}

async function disableTrigger(trigger: ClaimedTrigger, reason: string): Promise<void> {
  const committed = await commitTrigger(trigger, {
    enabled: false,
    next_poll_at: null,
    last_error: sanitizeLastError(reason),
    claimed_at: null,
    claimed_for: null,
    claim_token: null,
  })
  if (committed) logger.warn({ triggerId: trigger.id, reason: sanitizeLastError(reason) }, 'Event trigger disabled automatically')
}

/**
 * Transient org/workflow state (kill switch on, run limit reached, workflow
 * paused): the trigger stays ENABLED with its cursor intact, the claim is
 * released and the next poll is pushed out. Polling resumes by itself when the
 * state clears — nothing is permanently switched off by a temporary condition.
 */
async function deferTrigger(trigger: ClaimedTrigger, reason: string): Promise<void> {
  const delaySeconds = Math.max(300, Number(trigger.poll_interval_seconds) || 300)
  const committed = await commitTrigger(trigger, {
    next_poll_at: new Date(Date.now() + delaySeconds * 1000).toISOString(),
    last_error: sanitizeLastError(reason),
    claimed_at: null,
    claimed_for: null,
    claim_token: null,
  })
  if (committed) logger.info({ triggerId: trigger.id, reason: sanitizeLastError(reason) }, 'Event trigger poll deferred')
}

async function processClaimedTrigger(
  trigger: ClaimedTrigger,
  providers: EventTriggerProviderMap,
  startExecutionFn: typeof startExecution,
  tokenMinters: SelfManagedTokenMinterMap,
  credentiallessProviders: EventTriggerProviderMap,
): Promise<void> {
  // ── Tenant safety: workflow + project + org, verified on every poll ──────
  const { data: wf, error: workflowLookupError } = await supabaseAdmin
    .from(TABLES.workflows)
    .select('id, project_id, definition, version, published_definition, published_version, is_active')
    .eq('id', trigger.workflow_id)
    .maybeSingle()
  if (workflowLookupError) throw workflowLookupError
  if (!wf) {
    await disableTrigger(trigger, 'Disabled automatically: the workflow was deleted.')
    return
  }
  const { data: project, error: projectError } = await supabaseAdmin
    .from(TABLES.projects)
    .select('id, org_id')
    .eq('id', String(wf.project_id))
    .maybeSingle()
  if (projectError) throw projectError
  if (!project || String(project.org_id) !== trigger.org_id) {
    await disableTrigger(trigger, 'Disabled automatically: the workflow does not belong to this organization.')
    return
  }
  // Production serves the published snapshot (validated when it was
  // promoted), so only activity gates the poll.
  if (wf.is_active !== true) {
    await deferTrigger(trigger, 'Paused: the workflow is inactive. Polling resumes on its own once it is published and active.')
    return
  }

  // Fail closed: event polling must not start work when organization policy is unknown.
  let executionEnabled: boolean
  try {
    executionEnabled = await isFeatureEnabledStrict(trigger.org_id, FEATURE_FLAGS.executionEnabled)
  } catch (flagError) {
    logger.error({ triggerId: trigger.id, error: flagError }, 'Execution policy unavailable; deferring event poll')
    await deferTrigger(trigger, 'Paused: execution policy could not be verified. Event polling will retry shortly.')
    return
  }
  if (!executionEnabled) {
    await deferTrigger(trigger, 'Paused: executions are switched off for this organization. Polling resumes when they are switched back on.')
    return
  }

  // Plan run limit (same check runDueSchedules uses before starting runs).
  let planReason: string | null = null
  try {
    const planCheck = await checkPlanLimit(trigger.org_id)
    if (!planCheck.allowed) planReason = planCheck.reason ?? 'Plan run limit reached'
  } catch (planError) {
    logger.error({ triggerId: trigger.id, error: planError }, 'Plan limit verification failed; deferring event poll')
    await deferTrigger(trigger, 'Plan limit could not be verified; event polling will retry shortly.')
    return
  }
  if (planReason) {
    await deferTrigger(trigger, `Paused: ${planReason}. Polling resumes when the limit clears.`)
    return
  }

  // The node must still exist in the definition — a trigger row without its
  // node is an orphan and would poll with stale config. The published
  // snapshot decides: it is what the run will execute.
  const definition = (wf.published_definition ?? wf.definition) as WorkflowDefinition | null
  const nodes = definition && Array.isArray(definition.nodes) ? definition.nodes : []
  const node = nodes.find(n => n && typeof n === 'object' && (n as unknown as Record<string, unknown>).id === trigger.node_id && isEventTriggerNodeType((n as unknown as Record<string, unknown>).type))
  if (!node) {
    await disableTrigger(trigger, 'Disabled automatically: the event trigger node is no longer in the workflow.')
    return
  }

  // ── Credential: org + project scoped, verified on every poll ─────────────
  // A credential-less trigger (RSS) reads a public source: there is nothing to look up or decrypt.
  const credentialless = isCredentiallessEventTrigger(trigger.integration)
  let credentialRow: Record<string, unknown> = {}
  let decrypted: Record<string, unknown> = {}
  let accessToken = ''
  let persistCredentialFields: ConnectorContext['persistCredentialFields']
  if (!credentialless) {
    const credentialId = trigger.credential_id ? String(trigger.credential_id) : ''
    if (!credentialId) {
      await disableTrigger(trigger, 'Disabled automatically: the trigger has no credential.')
      return
    }
    const { data: credential, error: credentialError } = await supabaseAdmin
      .from(TABLES.credentials)
      .select('id, encrypted_data, integration_id, auth_type, is_valid')
      .eq('id', credentialId)
      .eq('project_id', String(wf.project_id))
      .maybeSingle()
    if (credentialError) throw credentialError
    if (!credential) {
      await disableTrigger(trigger, 'Disabled automatically: the credential was not found in this project. It may have been deleted or moved.')
      return
    }
    credentialRow = credential as Record<string, unknown>
    if (String(credentialRow.integration_id || '') !== trigger.integration) {
      await disableTrigger(trigger, `Disabled automatically: the selected credential is not a ${trigger.integration} credential.`)
      return
    }
    if (credentialRow.is_valid !== true) {
      await disableTrigger(trigger, 'Disabled automatically: the credential is marked invalid. Reconnect it, then re-save this node.')
      return
    }
    // Same decrypt + OAuth refresh path every other credential spend uses — an
    // expired Google token is refreshed here, not sent and rejected.
    const fresh = await loadFreshCredentialData(credentialRow as { id: unknown; auth_type: unknown; encrypted_data: unknown }, trigger.integration)
    if (!fresh.ok) {
      if (fresh.code === 'REFRESH_IN_PROGRESS' || fresh.code === 'OAUTH_REFRESH_FAILED' || fresh.code === 'OAUTH_CREDENTIAL_STATE_UPDATE_FAILED') {
        // Transient: back off and count toward the auto-disable like any failed poll.
        await handlePollFailure(trigger, new EventTriggerPollError('server', fresh.error))
        return
      }
      await disableTrigger(trigger, `Disabled automatically: ${fresh.error}.`)
      return
    }
    decrypted = fresh.data
    const minter = tokenMinters[trigger.integration]
    if (minter && hasSelfManagedOAuth(decrypted)) {
      persistCredentialFields = credentialFieldPersister(credentialId, decrypted)
      const minted = await mintSelfManagedAccessToken(trigger.integration, minter, {
        auth: { type: String(credentialRow.auth_type || 'oauth2') as ConnectorContext['auth']['type'], accessToken: '', apiKey: '', botToken: '', username: '', password: '', ...pickConnectorCredentialFields(decrypted) },
        env: {}, signal: AbortSignal.timeout(EVENT_TRIGGER_POLL_TIMEOUT_MS), persistCredentialFields,
      })
      if (!minted.ok) { await handlePollFailure(trigger, minted.error); return }
      accessToken = minted.accessToken
    } else {
      accessToken = typeof decrypted.access_token === 'string' && decrypted.access_token
        ? decrypted.access_token
        : typeof decrypted.token === 'string' && decrypted.token
          ? decrypted.token
          : typeof decrypted.accessToken === 'string'
            ? decrypted.accessToken
            : ''
    }
    // API-key, bot-token and basic-auth credentials carry no access token by design; each provider reads the
    // secret it needs and reports a missing one as an auth failure. Only a credential with no secret at all is dead.
    const hasSecret = Boolean(accessToken)
      || Boolean(decrypted.api_key || decrypted.apiKey)
      || Boolean(decrypted.bot_token || decrypted.botToken)
      || Boolean(decrypted.username || decrypted.password)
    if (!hasSecret) {
      await disableTrigger(trigger, 'Disabled automatically: the credential has no access token or key.')
      return
    }
  }

  // ── Config: fail closed on a broken one (counts toward auto-disable) ─────
  const configWarnings = validateEventTriggerConfig(trigger.integration, trigger.config)
  if (configWarnings.length > 0) {
    await handlePollFailure(trigger, new EventTriggerPollError('permanent', `Trigger config is invalid: ${configWarnings[0]}`), 0)
    return
  }

  const provider = credentialless ? credentiallessProviders[trigger.integration] : providers[trigger.integration]
  if (!provider) {
    await disableTrigger(trigger, `Disabled automatically: no provider for ${trigger.integration}.`)
    return
  }

  // ── Poll ─────────────────────────────────────────────────────────────────
  const ctx: ConnectorContext = {
    auth: {
      type: String(credentialRow.auth_type || 'api_key') as ConnectorContext['auth']['type'],
      accessToken,
      apiKey: String(decrypted.api_key || decrypted.apiKey || ''),
      botToken: String(decrypted.bot_token || decrypted.botToken || ''),
      username: String(decrypted.username || ''),
      password: String(decrypted.password || ''),
      ...pickConnectorCredentialFields(decrypted),
    },
    env: {},
    signal: AbortSignal.timeout(EVENT_TRIGGER_POLL_TIMEOUT_MS),
    persistCredentialFields,
  }

  let result
  try {
    result = await provider.poll(ctx, trigger.config ?? {}, trigger.cursor ?? null)
  } catch (pollError) {
    const classified = pollError instanceof EventTriggerPollError
      ? pollError
      : new EventTriggerPollError('server', pollError instanceof Error ? pollError.message : 'The provider poll failed')
    await handlePollFailure(trigger, classified)
    return
  }

  // Bounded batch: providers already cap their scan; the framework enforces
  // the delivery cap regardless of what a provider returns.
  const events = (result.events || []).slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)

  // Baseline: a cursor-less first poll always returns zero events with the
  // recorded "now" cursor — persist it and fire nothing.
  if (events.length === 0) {
    if (result.notice) logger.info({ triggerId: trigger.id, notice: result.notice }, 'Event trigger poll notice')
    await commitTrigger(trigger, {
      cursor: result.nextCursor,
      next_poll_at: new Date(Date.now() + Number(trigger.poll_interval_seconds) * 1000).toISOString(),
      last_polled_at: new Date().toISOString(),
      last_error: null,
      consecutive_failures: 0,
      claimed_at: null,
      claimed_for: null,
      claim_token: null,
    })
    return
  }

  // Deliver one event at a time, in order. Each commit advances the cursor to
  // exactly the delivered event's position — the crash-safe boundary.
  for (const event of events) {
    if (!isUsableEventId(event.id)) {
      // Fail loudly instead of silently dropping or producing an unsafe key.
      await handlePollFailure(trigger, new EventTriggerPollError('permanent', 'The provider returned an event id that cannot be used safely; nothing was delivered'), events.indexOf(event))
      return
    }
    const payload = truncateEventPayload(event.payload ?? {})
    const triggerData = attachSocialEventToTriggerData({
      eventTriggerId: trigger.id,
      integration: trigger.integration,
      event: trigger.event,
      eventId: event.id,
      data: payload,
    }, payload)
    let executionId: string
    try {
      executionId = await startExecutionFn({
        workflowId: String(wf.id),
        projectId: String(wf.project_id),
        triggeredBy: 'event',
        triggerData,
        background: true,
        workflowDefinition: definition ?? undefined,
        workflowVersion: Number(wf.published_version ?? (wf.version || 1)),
        requireActive: true,
        triggerIdempotencyKey: eventTriggerIdempotencyKey(trigger.id, event.id),
      })
    } catch (startError) {
      // Same event, same key, but the payload changed since the first delivery
      // (an issue edited between a crash and the re-poll). An execution for this
      // exact key already exists, so the event WAS delivered: advance, never wedge.
      if (startError instanceof IdempotencyConflictError) {
        executionId = 'deduplicated'
      } else {
      // A poison event (or a failing engine) must be visible and bounded: the
      // cursor stays BEFORE this event, the failure is recorded, backoff and the
      // 10-strike auto-disable apply. It can never fail silently forever.
      await handlePollFailure(
        trigger,
        new EventTriggerPollError('server', `Could not start the workflow for event ${event.id}: ${startError instanceof Error ? startError.message : 'unknown error'}`),
        events.indexOf(event),
      )
      return
      }
    }
    // The execution exists durably now (created or deduplicated) — the cursor
    // may safely advance past this event.
    const committed = await commitTrigger(trigger, {
      cursor: event.cursor,
      last_polled_at: new Date().toISOString(),
      last_error: null,
      consecutive_failures: 0,
    })
    if (!committed) {
      logger.warn({ triggerId: trigger.id, executionId }, 'Event trigger claim lost mid-batch; stopping delivery for this pass')
      return
    }
    logger.info({ triggerId: trigger.id, integration: trigger.integration, event: trigger.event, eventId: event.id, executionId }, 'Event trigger delivered')
  }

  // Batch delivered: release the claim and schedule the next poll.
  await commitTrigger(trigger, {
    cursor: events[events.length - 1].cursor,
    next_poll_at: new Date(Date.now() + Number(trigger.poll_interval_seconds) * 1000).toISOString(),
    last_polled_at: new Date().toISOString(),
    last_error: null,
    consecutive_failures: 0,
    claimed_at: null,
    claimed_for: null,
    claim_token: null,
  })
}

/** Failure rules: auth/credential → immediate disable; 10 strikes → disable; otherwise exponential backoff. */
async function handlePollFailure(trigger: ClaimedTrigger, pollError: EventTriggerPollError, alreadyDelivered = 0): Promise<void> {
  const message = sanitizeLastError(pollError.message)
  if (alreadyDelivered > 0) {
    logger.warn({ triggerId: trigger.id, alreadyDelivered }, 'Event trigger failed after delivering part of the batch')
  }

  if (pollError.kind === 'auth') {
    // A rejected Meta connection is flagged so the Connections page offers Reconnect, not just a disabled trigger.
    if (isMetaOAuthKey(trigger.integration) && trigger.credential_id) {
      await supabaseAdmin.from(TABLES.credentials).update({ is_valid: false, last_error: message }).eq('id', String(trigger.credential_id))
    }
    await disableTrigger(trigger, `Credential rejected by ${trigger.integration}: ${message}`)
    return
  }

  const failures = Math.max(1, Number(trigger.consecutive_failures ?? 0) + 1)
  if (failures >= EVENT_TRIGGER_MAX_CONSECUTIVE_FAILURES) {
    await disableTrigger(trigger, `Disabled automatically after ${failures} consecutive failed polls: ${message}`)
    return
  }

  const delaySeconds = backoffDelaySeconds(Number(trigger.poll_interval_seconds), failures)
  await commitTrigger(trigger, {
    consecutive_failures: failures,
    last_error: message,
    next_poll_at: new Date(Date.now() + delaySeconds * 1000).toISOString(),
    claimed_at: null,
    claimed_for: null,
    claim_token: null,
  })
}
