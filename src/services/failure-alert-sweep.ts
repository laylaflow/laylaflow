/**
 * Failure alert sweep — periodically checks for recently-failed
 * executions and sends a Slack alert to the org's configured channel.
 *
 * Follows the exact same pattern as the existing sweep services
 * (stuck-execution-cleanup, agent-memory-sweep, execution-retention-
 * sweep): a setInterval timer + a stop function + a pure-ish
 * sweep function.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * The sweep:
 *  1. Queries executions that transitioned to 'failed' or 'timeout'
 *     in the last SWEEP_INTERVAL window.
 *  2. For each failed execution, looks up the workflow name + the
 *     org's project → org_id chain.
 *  3. Finds the org's Slack credential (integration_id = 'slack') and
 *     sends a brief alert message.
 *  4. Records that the alert was sent (in the execution's `context`
 *     JSONB, key `failure_alert_sent`) so the same failure isn't
 *     alerted twice.
 *
 * If no Slack credential is configured for the org, the sweep skips
 * silently (the failure is still recorded in the execution log).
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import { decryptCredentialAsync } from './credential-vault'
import { encodeSensitiveField, decodeSensitiveField } from './data-encryption'
import { parseFailureSettings } from './error-workflow-sweep'
import logger from '@/lib/logger'

const SWEEP_INTERVAL_MS = 5 * 60 * 1000 // every 5 minutes
const FAILURE_STATUSES = ['failed', 'timeout']

let sweepTimer: ReturnType<typeof setInterval> | null = null

export function startFailureAlertSweep(): void {
  // Run immediately, then on interval.
  void sweepFailedExecutions()
  sweepTimer = setInterval(() => {
    void sweepFailedExecutions()
  }, SWEEP_INTERVAL_MS)
  if (sweepTimer.unref) sweepTimer.unref()
  logger.info({ intervalMs: SWEEP_INTERVAL_MS }, 'Failure alert sweep started')
}

export function stopFailureAlertSweep(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer)
    sweepTimer = null
    logger.info('Failure alert sweep stopped')
  }
}

/**
 * Find recently-failed executions that haven't been alerted yet, and
 * send a Slack alert for each. Exposed for testing.
 */
export async function sweepFailedExecutions(): Promise<number> {
  // Query executions that failed in the last interval window.
  const cutoff = new Date(Date.now() - SWEEP_INTERVAL_MS).toISOString()

  const { data: failedExecs, error } = await supabaseAdmin
    .from(TABLES.executions)
    .select('id, workflow_id, project_id, status, error, started_at, finished_at, context, created_at')
    .in('status', FAILURE_STATUSES)
    .gte('finished_at', cutoff)
    .order('finished_at', { ascending: false })
    .limit(50)

  if (error || !failedExecs || failedExecs.length === 0) {
    return 0
  }

  let alertCount = 0
  for (const exec of failedExecs) {
    // The persisted context/error are sealed at rest; decode before use.
    const context = (decodeSensitiveField('executions', 'context', exec.context) ?? {}) as Record<string, unknown>
    if (context.failure_alert_sent === true) continue

    // Look up the workflow name and failure settings. A workflow can opt out
    // of the org-level Slack alert per workflow (notifySlack: false) — for
    // example when an error workflow already reacts to its failures.
    const { data: workflow } = await supabaseAdmin
      .from(TABLES.workflows)
      .select('name, settings')
      .eq('id', exec.workflow_id)
      .maybeSingle()

    const workflowName = workflow?.name ?? exec.workflow_id
    const { notifySlackDisabled } = parseFailureSettings(workflow?.settings)
    if (notifySlackDisabled) continue

    // Look up the org_id via the project.
    const { data: project } = await supabaseAdmin
      .from(TABLES.projects)
      .select('org_id')
      .eq('id', exec.project_id)
      .maybeSingle()

    if (!project?.org_id) continue

    // Find the org's Slack credential.
    const slackCredential = await findSlackCredential(exec.project_id)
    if (!slackCredential) continue // no Slack configured — skip silently

    // Build and send the alert.
    const decodedError = decodeSensitiveField('executions', 'error', exec.error)
    const errorMessage = (decodedError as Record<string, unknown> | null | undefined)?.message ?? 'Unknown error'
    const alertText = formatAlertMessage({
      workflowName,
      executionId: exec.id,
      status: exec.status,
      errorMessage: String(errorMessage),
      finishedAt: exec.finished_at,
    })

    const sent = await sendSlackAlert(slackCredential.token, slackCredential.channel, alertText)
    if (!sent) continue

    // Mark the execution as alerted.
    await supabaseAdmin
      .from(TABLES.executions)
      .update({
        context: encodeSensitiveField('executions', 'context', { ...context, failure_alert_sent: true, failure_alert_sent_at: new Date().toISOString() }),
      })
      .eq('id', exec.id)

    alertCount += 1
  }

  if (alertCount > 0) {
    logger.info({ alertCount }, 'Failure alert sweep: sent alerts')
  }

  return alertCount
}

/** Find the project's Slack credential and extract the bot token +
 *  default channel. Returns null if no Slack credential exists. */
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
    logger.warn('Failure alert sweep: could not decrypt Slack credential')
    return null
  }
}

/** Send a Slack message via the chat.postMessage API. */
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
    if (!data.ok) {
      logger.warn({ slackError: data.error }, 'Failure alert sweep: Slack API error')
      return false
    }
    return true
  } catch (err) {
    logger.warn({ err }, 'Failure alert sweep: could not send Slack alert')
    return false
  }
}

/** Format the alert message. Pure function — exported for testing. */
export function formatAlertMessage(params: {
  workflowName: string
  executionId: string
  status: string
  errorMessage: string
  finishedAt: string | null
}): string {
  const time = params.finishedAt
    ? new Date(params.finishedAt).toISOString()
    : 'unknown time'
  return [
    `⚠️ *FlowPilot workflow failed*`,
    `*Workflow:* ${params.workflowName}`,
    `*Status:* ${params.status}`,
    `*Error:* ${params.errorMessage}`,
    `*Time:* ${time}`,
    `*Execution ID:* \`${params.executionId}\``,
  ].join('\n')
}
