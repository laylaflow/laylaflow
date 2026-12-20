// Event trigger sync — bridges the canvas `event_trigger` node and the
// `workflow_event_triggers` table (migration 0113).
//
// Design mirrors src/services/schedule-trigger-sync.ts deliberately:
// - Runs on the persisting path only (the validate route calls it when the
//   request carries no caller-provided draft). Draft definitions never write.
// - Select-then-write keeps trigger ids stable across re-validations.
// - A missing node is a strict no-op: rows this workflow already has are only
//   managed by their own node, and REST/tool-managed rows are never touched.
// - Everything invalid becomes a warning; is_valid stays owned by the DAG
//   validator and a bad node can never block validation.
// - Per-org enabled-trigger caps by plan (free 3, pro 25, enterprise
//   unlimited) are enforced here with a warning — the row is saved disabled,
//   never a crash.

import crypto from 'node:crypto'

import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { getEffectivePlan, type PlanTier } from '@/lib/plan-limits'
import { clampPollIntervalSeconds } from './event-triggers/helpers'
import {
  EVENT_TRIGGER_PROVIDERS,
  validateEventTriggerConfig,
} from './event-triggers'
import { INTEGRATION_EVENTS, isCredentiallessEventTrigger, isEventTriggerIntegration, type EventTriggerIntegration } from './event-triggers/types'

/** Enabled event triggers an org can run per plan. null = unlimited. */
const EVENT_TRIGGER_PLAN_CAPS: Record<PlanTier, number | null> = {
  free: 3,
  pro: 25,
  enterprise: null,
}

export interface EventTriggerSyncResult {
  synced: boolean
  triggerId?: string
  warnings: string[]
}

export interface ExtractedEventTriggerNode {
  nodeId: string
  integration: EventTriggerIntegration
  event: string
  credentialId: string
  config: Record<string, unknown>
  pollIntervalSeconds: number
  enabled: boolean
}

/**
 * Find the first `event_trigger` or `rss_trigger` node in a workflow definition and normalize
 * its data. Returns null when the definition has none.
 */
export function extractEventTriggerNode(definition: unknown): ExtractedEventTriggerNode | null {
  if (!definition || typeof definition !== 'object') return null
  const nodes = (definition as { nodes?: unknown }).nodes
  if (!Array.isArray(nodes)) return null
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue
    const typed = node as { id?: unknown; type?: unknown; data?: unknown }
    if (typed.type !== 'event_trigger' && typed.type !== 'rss_trigger') continue
    const data = (typed.data && typeof typed.data === 'object')
      ? typed.data as Record<string, unknown>
      : {}
    if (typed.type === 'rss_trigger') {
      // rss_trigger is the RSS integration of the event trigger framework: a public feed, no credential.
      return {
        nodeId: String(typed.id || ''),
        integration: 'rss',
        event: 'new_item',
        credentialId: '',
        config: { feedUrl: typeof data.feedUrl === 'string' ? data.feedUrl.trim() : '' },
        pollIntervalSeconds: clampPollIntervalSeconds(data.pollIntervalSeconds),
        enabled: data.enabled !== false,
      }
    }
    const integration = data.integration
    return {
      nodeId: String(typed.id || ''),
      integration: isEventTriggerIntegration(integration) ? integration : ('' as EventTriggerIntegration),
      event: typeof data.event === 'string' ? data.event : '',
      credentialId: typeof data.credentialId === 'string' ? data.credentialId.trim() : '',
      config: (data.config && typeof data.config === 'object' && !Array.isArray(data.config))
        ? data.config as Record<string, unknown>
        : {},
      pollIntervalSeconds: clampPollIntervalSeconds(data.pollIntervalSeconds),
      enabled: data.enabled !== false,
    }
  }
  return null
}

/**
 * Key-order-independent JSON. Postgres jsonb re-orders object keys on read, so
 * comparing a stored config with the node's config via plain JSON.stringify
 * reports a change on every re-validation and would reset the cursor to a new
 * baseline each time — silently dropping every event that arrived in between.
 */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/** Count enabled event trigger rows for an org, optionally excluding one row (it does not count against itself). */
async function countEnabledTriggers(orgId: string, excludeTriggerId?: string): Promise<number | null> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.workflow_event_triggers)
    .select('id')
    .eq('org_id', orgId)
    .eq('enabled', true)
  if (error) {
    logger.error({ orgId, error }, 'Failed to count enabled event triggers')
    return null
  }
  const ids = (Array.isArray(data) ? data : []).map(row => String((row as Record<string, unknown>).id))
  return excludeTriggerId ? ids.filter(id => id !== excludeTriggerId).length : ids.length
}

/**
 * Sync the `event_trigger` node config of a persisted workflow definition
 * into `workflow_event_triggers`. Validation warnings are returned instead of
 * throwing so an unconfigured node never blocks workflow validation.
 */
export async function syncEventTriggerForWorkflow(params: {
  workflowId: string
  orgId: string
  definition: unknown
  userId?: string | null
}): Promise<EventTriggerSyncResult> {
  const warnings: string[] = []
  const node = extractEventTriggerNode(params.definition)

  // No event_trigger node: do not touch the table at all.
  if (!node) return { synced: false, warnings }

  if (!node.nodeId) {
    warnings.push('Event trigger node has no id; trigger not provisioned.')
    return { synced: false, warnings }
  }
  if (!isEventTriggerIntegration(node.integration)) {
    warnings.push('Event trigger node has no integration (gmail, google_sheets or github); trigger not provisioned.')
    return { synced: false, warnings }
  }
  // The node exposes one event per integration; a mismatched event is a
  // hand-edited definition — refuse rather than provision a row that can never
  // poll coherently.
  if (node.event !== INTEGRATION_EVENTS[node.integration]) {
    warnings.push(`Event trigger event "${node.event || '(missing)'}" does not match the ${node.integration} integration; trigger not provisioned.`)
    return { synced: false, warnings }
  }
  if (!node.credentialId && !isCredentiallessEventTrigger(node.integration)) {
    warnings.push('Event trigger node has no credential; select one so the trigger can poll.')
    return { synced: false, warnings }
  }
  if (!isCredentiallessEventTrigger(node.integration) && !(node.integration in EVENT_TRIGGER_PROVIDERS && EVENT_TRIGGER_PROVIDERS[node.integration])) {
    warnings.push(`The ${node.integration} event trigger has no provider implementation; trigger not provisioned.`)
    return { synced: false, warnings }
  }
  const configWarnings = validateEventTriggerConfig(node.integration, node.config)
  if (configWarnings.length > 0) {
    // Fail closed on a broken config: provision nothing, explain why.
    warnings.push(`Event trigger config is incomplete: ${configWarnings[0]} Trigger not provisioned.`)
    return { synced: false, warnings }
  }

  const pollIntervalSeconds = node.pollIntervalSeconds

  const { data: existing } = await supabaseAdmin
    .from(TABLES.workflow_event_triggers)
    .select('id, integration, event, credential_id, config, enabled')
    .eq('workflow_id', params.workflowId)
    .eq('node_id', node.nodeId)
    .maybeSingle()

  const existingRow = existing && typeof existing === 'object' ? existing as Record<string, unknown> : null
  const configChanged = !existingRow
    || existingRow.integration !== node.integration
    || existingRow.event !== node.event
    || (existingRow.credential_id ?? '') !== (isCredentiallessEventTrigger(node.integration) ? '' : node.credentialId)
    || stableStringify(existingRow.config ?? {}) !== stableStringify(node.config)

  // Plan cap on ENABLED triggers. Over the cap the row is still written —
  // config and intent are preserved — but kept disabled, with a warning.
  let enabled = node.enabled
  if (enabled) {
    const { plan } = await getEffectivePlan(params.orgId)
    const cap = EVENT_TRIGGER_PLAN_CAPS[plan]
    if (cap !== null) {
      const count = await countEnabledTriggers(params.orgId, existingRow ? String(existingRow.id) : undefined)
      if (count !== null && count >= cap) {
        enabled = false
        warnings.push(`Your ${plan === 'free' ? 'Free' : plan} plan allows ${cap} enabled event triggers; this trigger was saved but stays disabled until you free one up or upgrade.`)
      }
    }
  }

  const nowIso = new Date().toISOString()

  if (existingRow) {
    const triggerId = String(existingRow.id)
    // A changed integration/event/credential/config is a new definition of
    // "new": reset to the baseline. Unchanged re-validations keep the cursor.
    const patch: Record<string, unknown> = {
      integration: node.integration,
      event: node.event,
      credential_id: isCredentiallessEventTrigger(node.integration) ? null : node.credentialId,
      config: node.config,
      enabled,
      poll_interval_seconds: pollIntervalSeconds,
      updated_at: nowIso,
    }
    if (configChanged) {
      patch.cursor = null
      patch.next_poll_at = enabled ? nowIso : null
      patch.consecutive_failures = 0
      patch.last_error = null
    } else if (enabled && existingRow.enabled !== true) {
      // Re-enabling polls promptly; the cursor survives so nothing replays.
      patch.next_poll_at = nowIso
    } else if (!enabled) {
      patch.next_poll_at = null
    }
    const { error } = await supabaseAdmin
      .from(TABLES.workflow_event_triggers)
      .update(patch)
      .eq('id', triggerId)
      .eq('org_id', params.orgId)
    if (error) {
      logger.error({ error, workflowId: params.workflowId, triggerId }, 'Failed to sync event trigger node')
      warnings.push('Failed to update the event trigger derived from the event trigger node.')
      return { synced: false, warnings }
    }
    return { synced: true, triggerId, warnings }
  }

  const triggerId = `evt-${crypto.randomUUID()}`
  const { error } = await supabaseAdmin
    .from(TABLES.workflow_event_triggers)
    .insert({
      id: triggerId,
      workflow_id: params.workflowId,
      org_id: params.orgId,
      node_id: node.nodeId,
      integration: node.integration,
      event: node.event,
      credential_id: isCredentiallessEventTrigger(node.integration) ? null : node.credentialId,
      config: node.config,
      enabled,
      poll_interval_seconds: pollIntervalSeconds,
      cursor: null,
      next_poll_at: enabled ? nowIso : null,
      created_by: params.userId || null,
    })
  if (error) {
    logger.error({ error, workflowId: params.workflowId }, 'Failed to create event trigger row')
    warnings.push('Failed to create the event trigger derived from the event trigger node.')
    return { synced: false, warnings }
  }
  return { synced: true, triggerId, warnings }
}
