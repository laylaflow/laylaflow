/**
 * Webhook health monitoring sweep — periodically checks for stale
 * webhooks that haven't fired in a configurable period (default:
 * 24 hours) and alerts the org via Slack.
 *
 * Follows the same pattern as the failure-alert-sweep and the other
 * existing sweep services.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * The sweep:
 *  1. Queries active webhooks whose last_triggered_at is older than
 *     the threshold (or NULL — never fired).
 *  2. For each stale webhook, looks up the workflow name + the
 *     project → org chain.
 *  3. Finds the project's Slack credential and sends an alert.
 *  4. Records that the alert was sent (in a new column on the
 *     webhooks table) so the same stale webhook isn't alerted twice
 *     per day. (For the first version, we use a simple in-memory Set
 *     to deduplicate within a single sweep session — no migration
 *     needed.)
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import { decryptCredentialAsync } from './credential-vault'
import logger from '@/lib/logger'

const SWEEP_INTERVAL_MS = 60 * 60 * 1000 // every 1 hour
const DEFAULT_STALE_THRESHOLD_HOURS = 24

let sweepTimer: ReturnType<typeof setInterval> | null = null
// In-memory dedup: webhook IDs already alerted in this sweep session.
const alertedWebhooks = new Set<string>()
// Sweeps run hourly; the dedup set is reset every 24th cycle (about daily) so a webhook that recovers
// and later goes stale again is alerted again.
const DEDUP_RESET_EVERY_CYCLES = 24
let sweepCycle = 0

/**
 * Housekeeping that must run every cycle, including cycles with no stale webhooks
 * (sweepStaleWebhooks returns early then).
 */
export async function runWebhookHealthMaintenance(): Promise<void> {
  sweepCycle += 1
  if (sweepCycle % DEDUP_RESET_EVERY_CYCLES === 0 || alertedWebhooks.size > 200) {
    alertedWebhooks.clear()
  }

  // Keep the idempotency ledger bounded: delivery rows older than 30 days are dropped by the
  // database function defined in migration 0016 (nothing else ever called it).
  try {
    const { error: purgeError } = await supabaseAdmin.rpc('cleanup_webhook_deliveries')
    if (purgeError) logger.warn({ err: purgeError }, 'Webhook delivery ledger cleanup failed')
  } catch (err) {
    logger.warn({ err }, 'Webhook delivery ledger cleanup failed')
  }
}

async function sweepCycleOnce(): Promise<void> {
  try {
    await sweepStaleWebhooks()
  } finally {
    await runWebhookHealthMaintenance()
  }
}

export function startWebhookHealthSweep(): void {
  void sweepCycleOnce()
  sweepTimer = setInterval(() => {
    void sweepCycleOnce()
  }, SWEEP_INTERVAL_MS)
  if (sweepTimer.unref) sweepTimer.unref()
  logger.info({ intervalMs: SWEEP_INTERVAL_MS }, 'Webhook health sweep started')
}

export function stopWebhookHealthSweep(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer)
    sweepTimer = null
    logger.info('Webhook health sweep stopped')
  }
}

/**
 * Find active webhooks that haven't fired in the threshold period and
 * send a Slack alert for each. Exposed for testing.
 */
export async function sweepStaleWebhooks(): Promise<number> {
  const thresholdHours = parseInt(
    process.env.WEBHOOK_STALE_THRESHOLD_HOURS ?? String(DEFAULT_STALE_THRESHOLD_HOURS),
    10,
  )
  if (!Number.isFinite(thresholdHours) || thresholdHours < 1) return 0

  const cutoff = new Date(Date.now() - thresholdHours * 60 * 60 * 1000).toISOString()

  // Query active webhooks whose last_triggered_at is older than the
  // cutoff OR is NULL (never fired). We only check webhooks created
  // at least thresholdHours ago (a newly created webhook that hasn't
  // fired yet is not stale — it just hasn't been used).
  const createdCutoff = new Date(Date.now() - thresholdHours * 60 * 60 * 1000).toISOString()

  const { data: staleWebhooks, error } = await supabaseAdmin
    .from(TABLES.webhooks)
    .select('id, project_id, workflow_id, path, last_triggered_at, trigger_count, created_at, is_active')
    .eq('is_active', true)
    .lt('created_at', createdCutoff)
    .or(`last_triggered_at.lt.${cutoff},last_triggered_at.is.null`)
    .limit(50)

  if (error || !staleWebhooks || staleWebhooks.length === 0) {
    return 0
  }

  let alertCount = 0
  for (const webhook of staleWebhooks) {
    // Skip if already alerted in this sweep session.
    if (alertedWebhooks.has(webhook.id)) continue

    // Look up the workflow name.
    const { data: workflow } = await supabaseAdmin
      .from(TABLES.workflows)
      .select('name')
      .eq('id', webhook.workflow_id)
      .maybeSingle()

    const workflowName = workflow?.name ?? webhook.workflow_id

    // Look up the org_id via the project.
    const { data: project } = await supabaseAdmin
      .from(TABLES.projects)
      .select('org_id')
      .eq('id', webhook.project_id)
      .maybeSingle()

    if (!project?.org_id) continue

    // Find the project's Slack credential.
    const slackCredential = await findSlackCredential(webhook.project_id)
    if (!slackCredential) continue

    // Build and send the alert.
    const alertText = formatWebhookAlertMessage({
      webhookPath: webhook.path,
      workflowName,
      lastTriggeredAt: webhook.last_triggered_at,
      triggerCount: webhook.trigger_count,
      thresholdHours,
    })

    const sent = await sendSlackAlert(slackCredential.token, slackCredential.channel, alertText)
    if (!sent) continue

    // Mark as alerted so we don't re-alert in the next sweep cycle.
    alertedWebhooks.add(webhook.id)
    alertCount += 1
  }

  // Clear the dedup set periodically (every 24 sweep cycles ≈ once
  // per day at 1-hour intervals) so that a webhook that starts firing
  // again and then goes stale again gets re-alerted.
  if (alertCount > 0) {
    logger.info({ alertCount }, 'Webhook health sweep: sent stale webhook alerts')
  }

  return alertCount
}

/** Find the project's Slack credential. Same as in failure-alert-sweep. */
async function findSlackCredential(projectId: string): Promise<{ token: string; channel: string } | null> {
  const { data: credential, error } = await supabaseAdmin
    .from(TABLES.credentials)
    .select('encrypted_data, integration_id')
    .eq('project_id', projectId)
    .eq('integration_id', 'slack')
    .eq('is_valid', true)
    .maybeSingle()

  if (error || !credential) return null

  try {
    const decrypted = await decryptCredentialAsync(credential.encrypted_data)
    const token = (decrypted.botToken ?? decrypted.accessToken ?? '') as string
    const channel = (decrypted.channel ?? '#alerts') as string
    if (!token) return null
    return { token, channel }
  } catch {
    return null
  }
}

/** Send a Slack message. Same as in failure-alert-sweep. */
async function sendSlackAlert(token: string, channel: string, text: string): Promise<boolean> {
  try {
    const res = await fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ channel, text }),
      signal: AbortSignal.timeout(10_000),
    })
    const data = await res.json() as Record<string, unknown>
    return data.ok === true
  } catch {
    return false
  }
}

/** Format the webhook health alert message. Pure function — exported for testing. */
export function formatWebhookAlertMessage(params: {
  webhookPath: string
  workflowName: string
  lastTriggeredAt: string | null
  triggerCount: number
  thresholdHours: number
}): string {
  const status = params.lastTriggeredAt
    ? `last fired ${new Date(params.lastTriggeredAt).toISOString()}`
    : 'never fired'

  return [
    `📡 *LaylaFlow webhook is stale*`,
    `*Workflow:* ${params.workflowName}`,
    `*Webhook path:* \`${params.webhookPath}\``,
    `*Status:* ${status}`,
    `*Total triggers:* ${params.triggerCount}`,
    `*Threshold:* ${params.thresholdHours} hours`,
    ``,
    `This webhook hasn't received a request in over ${params.thresholdHours} hours. The upstream service may have changed its API or stopped sending events.`,
  ].join('\n')
}
