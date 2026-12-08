/**
 * Native webhook subscriptions — service layer.
 *
 * A subscription is an org-owned HTTPS endpoint that receives LaylaFlow
 * platform events. This module owns the resource lifecycle: create (with
 * plan limits and a generated signing secret shown exactly once), update,
 * secret rotation, resume after auto-pause, delete, the delivery ledger and
 * manual redelivery/test sends.
 *
 * Tenant discipline (the H-1 lesson): every read and write is scoped by
 * org_id in addition to the resource id, and the signing secret is never
 * returned by any query — it is decrypted only inside the delivery worker.
 */

import crypto from 'node:crypto'
import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { safeSingle } from '@/lib/api-handler'
import { assertSafeOutboundUrl, UnsafeUrlError } from '@/lib/url-safety'
import { encryptCredential, decryptCredentialAsync } from './credential-vault'
import { checkSubscriptionCanResume, checkWebhookSubscriptionLimit } from '@/lib/plan-limits'
import { isSubscribableEventType, SUBSCRIPTION_TEST_EVENT_TYPE } from './event-catalog'
import { enqueue } from './queue-manager'

export const DELIVERY_QUEUE = 'event-deliveries'

export const MAX_SUBSCRIPTIONS_LIST = 200
export const TEST_EVENTS_PER_HOUR = 10

export interface EventSubscription {
  id: string
  orgId: string
  projectId: string
  name: string
  endpointUrl: string
  eventTypes: string[]
  secretVersion: number
  status: 'active' | 'paused' | 'disabled'
  consecutiveFailures: number
  pausedAt: string | null
  pausedReason: string | null
  lastDeliveryAt: string | null
  createdAt: string
  updatedAt: string
}

const SUBSCRIPTION_COLUMNS = 'id, org_id, project_id, name, endpoint_url, event_types, secret_version, status, consecutive_failures, paused_at, paused_reason, last_delivery_at, created_at, updated_at'

interface SubscriptionRow extends Record<string, unknown> {
  id: string
  org_id: string
  project_id: string
  name: string
  endpoint_url: string
  event_types: string[]
  secret_version: number
  status: string
  consecutive_failures: number
  paused_at: string | null
  paused_reason: string | null
  last_delivery_at: string | null
  created_at: string
  updated_at: string
}

function toSubscription(row: SubscriptionRow): EventSubscription {
  return {
    id: row.id,
    orgId: row.org_id,
    projectId: row.project_id,
    name: row.name,
    endpointUrl: row.endpoint_url,
    eventTypes: Array.isArray(row.event_types) ? row.event_types : [],
    secretVersion: row.secret_version,
    status: (row.status as EventSubscription['status']) ?? 'active',
    consecutiveFailures: row.consecutive_failures,
    pausedAt: row.paused_at,
    pausedReason: row.paused_reason,
    lastDeliveryAt: row.last_delivery_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

// ── Pure validators (exported for tests) ─────────────────────────────────────

export function validateSubscriptionName(name: unknown): string | null {
  if (typeof name !== 'string') return 'name must be a string'
  const trimmed = name.trim()
  if (trimmed.length < 1 || trimmed.length > 120) return 'name must be 1-120 characters'
  return null
}

/**
 * Endpoint URLs must be https and resolve to public addresses at delivery
 * time (safeFetch enforces DNS pinning + private-IP rejection per attempt).
 * Requiring https at create time keeps the contract predictable: plaintext
 * event delivery would expose the signing timestamp/body to the network.
 */
export function validateEndpointUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return 'endpointUrl must be a string'
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) return 'endpointUrl is required'
  if (trimmed.length > 2048) return 'endpointUrl must be at most 2048 characters'
  try {
    assertSafeOutboundUrl(trimmed)
  } catch (error) {
    if (error instanceof UnsafeUrlError) return `endpointUrl is not allowed: ${error.message}`
    return 'endpointUrl is not allowed'
  }
  return null
}

export function validateSubscriptionEventTypes(types: unknown): string[] | string {
  if (!Array.isArray(types)) return 'eventTypes must be an array of event names'
  if (types.length === 0) return 'eventTypes must contain at least one event type'
  if (types.length > 50) return 'eventTypes must contain at most 50 event types'
  const unique = new Set<string>()
  for (const type of types) {
    if (!isSubscribableEventType(type)) {
      return `Unknown event type. Valid types: execution.completed, execution.failed, workflow.published, credential.rotated`
    }
    unique.add(type)
  }
  return [...unique]
}

export function generateSubscriptionSecret(): { secret: string; encrypted: string } {
  const secret = crypto.randomBytes(32).toString('hex')
  return { secret, encrypted: encryptCredential({ value: secret }) }
}

async function decryptSubscriptionSecret(encrypted: string): Promise<string> {
  const data = await decryptCredentialAsync(encrypted)
  const value = data.value
  if (typeof value !== 'string' || value.length === 0) throw new Error('Subscription signing secret is missing from the vault envelope')
  return value
}

// ── CRUD ─────────────────────────────────────────────────────────────────────

export interface CreateSubscriptionInput {
  orgId: string
  projectId: string
  userId: string
  name: unknown
  endpointUrl: unknown
  eventTypes: unknown
}

export async function createSubscription(
  input: CreateSubscriptionInput,
): Promise<{ ok: true; subscription: EventSubscription; secret: string } | { ok: false; status: 400 | 402 | 500; message: string }> {
  const nameError = validateSubscriptionName(input.name)
  if (nameError) return { ok: false, status: 400, message: nameError }
  const urlError = validateEndpointUrl(input.endpointUrl)
  if (urlError) return { ok: false, status: 400, message: urlError }
  const types = validateSubscriptionEventTypes(input.eventTypes)
  if (typeof types === 'string') return { ok: false, status: 400, message: types }

  const limit = await checkWebhookSubscriptionLimit(input.orgId)
  if (!limit.allowed) return { ok: false, status: 402, message: limit.reason ?? 'Event subscription limit reached' }

  const { secret, encrypted } = generateSubscriptionSecret()
  const { data, error } = await supabaseAdmin
    .from(TABLES.event_subscriptions)
    .insert({
      org_id: input.orgId,
      project_id: input.projectId,
      name: String(input.name).trim(),
      endpoint_url: String(input.endpointUrl).trim(),
      event_types: types,
      secret_encrypted: encrypted,
      status: 'active',
      created_by: input.userId,
    })
    .select(SUBSCRIPTION_COLUMNS)
    .single()

  if (error || !data) {
    logger.error({ error, orgId: input.orgId }, 'Failed to create event subscription')
    return { ok: false, status: 500, message: 'Failed to create event subscription' }
  }
  return { ok: true, subscription: toSubscription(data as SubscriptionRow), secret }
}

export async function listSubscriptions(orgId: string, projectId?: string): Promise<EventSubscription[]> {
  let query = supabaseAdmin
    .from(TABLES.event_subscriptions)
    .select(SUBSCRIPTION_COLUMNS)
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
    .limit(MAX_SUBSCRIPTIONS_LIST)
  if (projectId) query = query.eq('project_id', projectId)
  const { data, error } = await query
  if (error) {
    logger.error({ error, orgId }, 'Failed to list event subscriptions')
    return []
  }
  return (data ?? []).map(row => toSubscription(row as SubscriptionRow))
}

export async function getSubscription(id: string, orgId: string): Promise<EventSubscription | null> {
  const { data } = await safeSingle(
    supabaseAdmin
      .from(TABLES.event_subscriptions)
      .select(SUBSCRIPTION_COLUMNS)
      .eq('id', id)
      .eq('org_id', orgId),
  )
  return data ? toSubscription(data as SubscriptionRow) : null
}

export interface UpdateSubscriptionInput {
  name?: unknown
  endpointUrl?: unknown
  eventTypes?: unknown
  status?: unknown
}

export async function updateSubscription(
  id: string,
  orgId: string,
  updates: UpdateSubscriptionInput,
): Promise<{ ok: true; subscription: EventSubscription } | { ok: false; status: 400 | 404 | 500; message: string }> {
  const patch: Record<string, unknown> = {}

  if (updates.name !== undefined) {
    const nameError = validateSubscriptionName(updates.name)
    if (nameError) return { ok: false, status: 400, message: nameError }
    patch.name = String(updates.name).trim()
  }
  if (updates.endpointUrl !== undefined) {
    const urlError = validateEndpointUrl(updates.endpointUrl)
    if (urlError) return { ok: false, status: 400, message: urlError }
    patch.endpoint_url = String(updates.endpointUrl).trim()
  }
  if (updates.eventTypes !== undefined) {
    const types = validateSubscriptionEventTypes(updates.eventTypes)
    if (typeof types === 'string') return { ok: false, status: 400, message: types }
    patch.event_types = types
  }

  if (updates.status !== undefined) {
    // 'paused' is system-managed (sustained-failure auto-pause). Users move a
    // subscription between 'active' and 'disabled'; resuming is explicit.
    if (updates.status !== 'active' && updates.status !== 'disabled') {
      return { ok: false, status: 400, message: 'status must be "active" or "disabled"; "paused" is set automatically after sustained delivery failures' }
    }
    patch.status = updates.status
    if (updates.status === 'active') {
      const room = await checkSubscriptionCanResume(orgId, id)
      if (!room.allowed) return { ok: false, status: 400, message: room.reason ?? 'Your plan does not allow another active subscription' }
      // Resuming clears the failure streak so auto-pause does not re-trigger
      // on an old count.
      patch.consecutive_failures = 0
      patch.paused_at = null
      patch.paused_reason = null
    }
  }

  if (Object.keys(patch).length === 0) {
    return { ok: false, status: 400, message: 'Provide at least one of: name, endpointUrl, eventTypes, status' }
  }

  const { data, error } = await supabaseAdmin
    .from(TABLES.event_subscriptions)
    .update(patch)
    .eq('id', id)
    .eq('org_id', orgId)
    .select(SUBSCRIPTION_COLUMNS)
    .single()

  if (error || !data) {
    // PostgrestError carries a typed `code`; PGRST116 = zero rows updated,
    // which under the org scope means the id belongs to someone else.
    const notFound = error?.code === 'PGRST116'
    if (notFound) return { ok: false, status: 404, message: 'Subscription not found' }
    logger.error({ error, id, orgId }, 'Failed to update event subscription')
    return { ok: false, status: 500, message: 'Failed to update event subscription' }
  }
  return { ok: true, subscription: toSubscription(data as SubscriptionRow) }
}

export async function deleteSubscription(id: string, orgId: string): Promise<boolean> {
  const { error } = await supabaseAdmin
    .from(TABLES.event_subscriptions)
    .delete()
    .eq('id', id)
    .eq('org_id', orgId)
  if (error) {
    logger.error({ error, id, orgId }, 'Failed to delete event subscription')
    return false
  }
  return true
}

// ── Secret rotation ──────────────────────────────────────────────────────────

export async function rotateSubscriptionSecret(
  id: string,
  orgId: string,
): Promise<{ ok: true; secret: string; secretVersion: number } | { ok: false; status: 404 | 500; message: string }> {
  // The version is a receiver-facing hint (which signing secret produced the
  // signature), not a correctness guarantee, so a read-modify-write under the
  // org scope is sufficient; two concurrent rotations converge on one secret.
  const current = await getSubscription(id, orgId)
  if (!current) return { ok: false, status: 404, message: 'Subscription not found' }
  const nextVersion = current.secretVersion + 1

  const { secret, encrypted } = generateSubscriptionSecret()
  const { error } = await supabaseAdmin
    .from(TABLES.event_subscriptions)
    .update({ secret_encrypted: encrypted, secret_version: nextVersion })
    .eq('id', id)
    .eq('org_id', orgId)
  if (error) {
    logger.error({ error, id, orgId }, 'Failed to rotate subscription secret')
    return { ok: false, status: 500, message: 'Failed to rotate signing secret' }
  }
  return { ok: true, secret, secretVersion: nextVersion }
}

// ── Delivery ledger ──────────────────────────────────────────────────────────

export interface EventDeliveryRecord {
  id: string
  subscriptionId: string
  eventType: string
  eventId: string
  status: 'pending' | 'delivering' | 'delivered' | 'failed' | 'dead'
  attempt: number
  maxAttempts: number
  nextAttemptAt: string
  lastResponseStatus: number | null
  lastError: string | null
  deliveredAt: string | null
  createdAt: string
}

const DELIVERY_COLUMNS = 'id, subscription_id, event_type, event_id, status, attempt, max_attempts, next_attempt_at, last_response_status, last_error, delivered_at, created_at'

interface DeliveryRow extends Record<string, unknown> {
  id: string
  subscription_id: string
  event_type: string
  event_id: string
  status: string
  attempt: number
  max_attempts: number
  next_attempt_at: string
  last_response_status: number | null
  last_error: string | null
  delivered_at: string | null
  created_at: string
}

function toDelivery(row: DeliveryRow): EventDeliveryRecord {
  return {
    id: row.id,
    subscriptionId: row.subscription_id,
    eventType: row.event_type,
    eventId: row.event_id,
    status: (row.status as EventDeliveryRecord['status']) ?? 'pending',
    attempt: row.attempt,
    maxAttempts: row.max_attempts,
    nextAttemptAt: row.next_attempt_at,
    lastResponseStatus: row.last_response_status,
    lastError: row.last_error,
    deliveredAt: row.delivered_at,
    createdAt: row.created_at,
  }
}

export async function listSubscriptionDeliveries(
  subscriptionId: string,
  orgId: string,
  opts: { limit?: number; offset?: number } = {},
): Promise<EventDeliveryRecord[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100)
  const offset = Math.max(opts.offset ?? 0, 0)
  const { data, error } = await supabaseAdmin
    .from(TABLES.event_deliveries)
    .select(DELIVERY_COLUMNS)
    .eq('subscription_id', subscriptionId)
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1)
  if (error) {
    logger.error({ error, subscriptionId, orgId }, 'Failed to list event deliveries')
    return []
  }
  return (data ?? []).map(row => toDelivery(row as DeliveryRow))
}

/**
 * Requeue a failed or dead-lettered delivery. Delivered rows are never
 * re-sent through this path: the event content is immutable and the receiver
 * already acknowledged it.
 */
export async function redeliverDelivery(
  subscriptionId: string,
  deliveryId: string,
  orgId: string,
): Promise<{ ok: true } | { ok: false; status: 400 | 404; message: string }> {
  const { data: delivery } = await safeSingle(
    supabaseAdmin
      .from(TABLES.event_deliveries)
      .select(DELIVERY_COLUMNS)
      .eq('id', deliveryId)
      .eq('subscription_id', subscriptionId)
      .eq('org_id', orgId),
  )
  if (!delivery) return { ok: false, status: 404, message: 'Delivery not found' }
  const record = toDelivery(delivery as DeliveryRow)
  if (record.status === 'delivered' || record.status === 'pending' || record.status === 'delivering') {
    return { ok: false, status: 400, message: `Delivery is ${record.status}; only failed or dead-lettered deliveries can be redelivered` }
  }

  const { error } = await supabaseAdmin
    .from(TABLES.event_deliveries)
    .update({ status: 'pending', next_attempt_at: new Date().toISOString(), last_error: null })
    .eq('id', deliveryId)
    .eq('subscription_id', subscriptionId)
    .eq('org_id', orgId)
    .in('status', ['failed', 'dead'])
  if (error) {
    logger.error({ error, deliveryId, orgId }, 'Failed to requeue event delivery')
    return { ok: false, status: 400, message: 'Failed to requeue delivery' }
  }
  await enqueueDelivery(deliveryId)
  return { ok: true }
}

// ── Delivery enqueue helper ──────────────────────────────────────────────────

export async function enqueueDelivery(deliveryId: string): Promise<void> {
  try {
    await enqueue(DELIVERY_QUEUE, { deliveryId })
  } catch (error) {
    // The durable delivery row stays pending; the reconciliation sweep's
    // due-delivery scan will enqueue it again on the next pass.
    logger.error({ error, deliveryId }, 'Failed to enqueue event delivery job')
  }
}

// ── Test deliveries ──────────────────────────────────────────────────────────

export async function sendTestEvent(
  subscriptionId: string,
  orgId: string,
): Promise<{ ok: true; deliveryId: string } | { ok: false; status: 400 | 404 | 429 | 500; message: string }> {
  const subscription = await getSubscription(subscriptionId, orgId)
  if (!subscription) return { ok: false, status: 404, message: 'Subscription not found' }
  if (subscription.status === 'disabled') {
    return { ok: false, status: 400, message: 'Subscription is disabled; activate it before sending a test event' }
  }

  const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const { count, error: countError } = await supabaseAdmin
    .from(TABLES.event_deliveries)
    .select('id', { count: 'exact', head: true })
    .eq('subscription_id', subscriptionId)
    .eq('event_type', SUBSCRIPTION_TEST_EVENT_TYPE)
    .gte('created_at', hourAgo)
  if (!countError && count !== null && count >= TEST_EVENTS_PER_HOUR) {
    return { ok: false, status: 429, message: `Test event limit reached (${TEST_EVENTS_PER_HOUR} per hour). Try again later.` }
  }

  const eventId = `test:${subscriptionId}:${crypto.randomUUID()}`
  const payload = {
    id: eventId,
    type: SUBSCRIPTION_TEST_EVENT_TYPE,
    api_version: '2026-11-01',
    created_at: new Date().toISOString(),
    org_id: orgId,
    data: {
      subscriptionId,
      sentAt: new Date().toISOString(),
      message: 'This is a LaylaFlow test delivery. Verify it with your signing secret.',
    },
  }

  const { data: inserted, error } = await supabaseAdmin
    .from(TABLES.event_deliveries)
    .insert({
      subscription_id: subscriptionId,
      org_id: orgId,
      event_type: SUBSCRIPTION_TEST_EVENT_TYPE,
      event_id: eventId,
      payload,
    })
    .select('id')
    .single()
  if (error || !inserted) {
    logger.error({ error, subscriptionId, orgId }, 'Failed to record test delivery')
    return { ok: false, status: 500, message: 'Failed to schedule test delivery' }
  }
  await enqueueDelivery(String((inserted as Record<string, unknown>).id))
  return { ok: true, deliveryId: String((inserted as Record<string, unknown>).id) }
}

// Re-exported for the delivery worker, which is the only other module that
// may decrypt a subscription secret.
export { decryptSubscriptionSecret }
