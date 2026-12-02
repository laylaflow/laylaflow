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
import { sanitizeErrorMessage } from '@/lib/redaction'

const SWEEP_INTERVAL_MS = 60 * 1000 // immediate terminal hook plus 1-minute recovery sweep
const FAILURE_LOOKBACK_MS = 24 * 60 * 60 * 1000 // recover alerts missed during worker restarts
const FAILURE_STATUSES = ['failed', 'timeout']
const RESEND_URL = 'https://api.resend.com/emails'
const alertingExecutionIds = new Set<string>()
const SAFE_EMAIL = /^[^\s<>"',;\\\u0000-\u001F]{1,64}@[^\s<>"',;\\\u0000-\u001F]{1,255}$/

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
export async function sweepFailedExecutions(executionId?: string): Promise<number> {
  // The terminal-event hook may target one execution; the periodic sweep is
  // a 24-hour recovery backstop for worker restarts and missed notifications.
  const cutoff = new Date(Date.now() - FAILURE_LOOKBACK_MS).toISOString()
  let query = supabaseAdmin
    .from(TABLES.executions)
    .select('id, workflow_id, project_id, created_by, current_node_id, workflow_definition, status, error, finished_at, context, created_at')
    .in('status', FAILURE_STATUSES)
    .gte('finished_at', cutoff)
  if (executionId) query = query.eq('id', executionId)
  const { data: failedExecs, error } = await query
    .order('finished_at', { ascending: false })
    .limit(executionId ? 1 : 50)

  if (error || !failedExecs || failedExecs.length === 0) {
    return 0
  }

  let alertCount = 0
  for (const exec of failedExecs) {
    const execId = String(exec.id)
    if (alertingExecutionIds.has(execId)) continue
    alertingExecutionIds.add(execId)
    try {
      const context = (decodeSensitiveField('executions', 'context', exec.context) ?? {}) as Record<string, unknown>
      if (context.failure_alert_sent === true) continue

      const { data: workflow } = await supabaseAdmin
        .from(TABLES.workflows)
        .select('name, settings')
        .eq('id', exec.workflow_id)
        .maybeSingle()
      const workflowName = workflow?.name ?? exec.workflow_id
      const { notifySlackDisabled, notifyEmailDisabled, emailTo } = parseFailureSettings(workflow?.settings)

      const { data: project } = await supabaseAdmin
        .from(TABLES.projects)
        .select('org_id')
        .eq('id', exec.project_id)
        .maybeSingle()
      if (!project?.org_id) continue

      const { data: failedNode } = await supabaseAdmin
        .from(TABLES.node_executions)
        .select('node_id, created_at')
        .eq('execution_id', exec.id)
        .in('status', ['error', 'failed'])
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      const failedStepId = String(exec.current_node_id || failedNode?.node_id || '')
      const definition = exec.workflow_definition && typeof exec.workflow_definition === 'object'
        ? exec.workflow_definition as { nodes?: Array<{ id?: string; data?: Record<string, unknown> }> }
        : {}
      const failedStep = definition.nodes?.find(node => node.id === failedStepId)
      const failedStepName = String(failedStep?.data?.label || failedStepId || 'Unknown step')
      const appUrl = (process.env.NEXT_PUBLIC_APP_URL || '').trim().replace(/\/+$/, '')
      const resumeUrl = appUrl
        ? `${appUrl}/workspaces/${encodeURIComponent(String(exec.project_id))}/runs/${encodeURIComponent(execId)}${failedStepId ? `?focusStep=${encodeURIComponent(failedStepId)}` : ''}`
        : ''

      const decodedError = decodeSensitiveField('executions', 'error', exec.error)
      const rawError = decodedError && typeof decodedError === 'object' && !Array.isArray(decodedError)
        ? (decodedError as Record<string, unknown>).message
        : decodedError
      const errorMessage = sanitizeErrorMessage(typeof rawError === 'string' ? rawError : 'Unknown error')
      const alertText = formatAlertMessage({
        workflowName,
        executionId: execId,
        status: exec.status,
        errorMessage,
        finishedAt: exec.finished_at,
        resumeUrl,
      })

      const channels: string[] = []
      const ownerId = typeof exec.created_by === 'string' ? exec.created_by : ''
      if (process.env.RESEND_API_KEY && process.env.NOTIFICATION_FROM_EMAIL && appUrl) {
        const recipients = new Set<string>()
        if (ownerId && !notifyEmailDisabled) {
          const { data: owner } = await supabaseAdmin
            .from(TABLES.profiles)
            .select('email')
            .eq('id', ownerId)
            .maybeSingle()
          if (typeof owner?.email === 'string') recipients.add(owner.email.trim().toLowerCase())
        }
        for (const address of emailTo) recipients.add(address)
        let sentAny = false
        for (const to of recipients) {
          if (!SAFE_EMAIL.test(to)) continue
          const message = buildFailureAlertEmail({ to, workflowName: String(workflowName), failedStepName, errorMessage, resumeUrl })
          if (await sendFailureEmail(message)) sentAny = true
        }
        if (sentAny) channels.push('email')
      }

      if (!notifySlackDisabled) {
        const slackCredential = await findSlackCredential(String(exec.project_id))
        if (slackCredential && await sendSlackAlert(slackCredential.token, slackCredential.channel, alertText)) channels.push('slack')
      }

      if (channels.length === 0) continue
      const { error: markError } = await supabaseAdmin
        .from(TABLES.executions)
        .update({
          context: encodeSensitiveField('executions', 'context', {
            ...context,
            failure_alert_sent: true,
            failure_alert_sent_at: new Date().toISOString(),
            failure_alert_channels: channels,
          }),
        })
        .eq('id', exec.id)
      if (markError) logger.warn({ executionId: execId, error: markError }, 'Failure alert sent but could not be marked as delivered')
      alertCount += 1
    } catch (error) {
      logger.warn({ executionId: execId, error: error instanceof Error ? error.message : 'unknown' }, 'Failure alert delivery failed')
    } finally {
      alertingExecutionIds.delete(execId)
    }
  }

  if (alertCount > 0) {
    logger.info({ alertCount }, 'Failure alert sweep: sent alerts')
  }

  return alertCount
}

export interface FailureAlertEmail {
  to: string
  subject: string
  text: string
  html: string
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

export function buildFailureAlertEmail(params: {
  to: string
  workflowName: string
  failedStepName: string
  errorMessage: string
  resumeUrl: string
}): FailureAlertEmail {
  const subject = `[LaylaFlow] Action needed: "${params.workflowName}" paused on step "${params.failedStepName}"`
  const text = [
    `Workflow "${params.workflowName}" failed on step "${params.failedStepName}".`,
    `Error: ${params.errorMessage}`,
    '',
    'Previous steps were saved. Fix the issue and resume without duplicate actions:',
    params.resumeUrl,
  ].join('\n')
  const html = `<p>Workflow "<strong>${escapeHtml(params.workflowName)}</strong>" failed on step "<strong>${escapeHtml(params.failedStepName)}</strong>".</p><p>Error: ${escapeHtml(params.errorMessage)}</p><p>Previous steps were saved. Fix the issue and resume without duplicate actions:</p><p><a href="${escapeHtml(params.resumeUrl)}">Continue from failed step</a></p>`
  return { to: params.to, subject, text, html }
}

async function sendFailureEmail(email: FailureAlertEmail): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY
  const from = process.env.NOTIFICATION_FROM_EMAIL
  if (!apiKey || !from || !email.to) return false
  try {
    const response = await fetch(RESEND_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [email.to], subject: email.subject, text: email.text, html: email.html }),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
    await response.body?.cancel().catch(() => undefined)
    return response.ok
  } catch (error) {
    logger.warn({ error: error instanceof Error ? error.message : 'unknown' }, 'Failure alert email could not be sent')
    return false
  }
}

/** Find the project's Slack credential and extract the bot token +
 *  default channel. Returns null if no Slack credential exists. */
export async function findSlackCredential(projectId: string): Promise<{ token: string; channel: string } | null> {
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
export async function sendSlackAlert(token: string, channel: string, text: string): Promise<boolean> {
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
  resumeUrl?: string
}): string {
  const time = params.finishedAt
    ? new Date(params.finishedAt).toISOString()
    : 'unknown time'
  return [
    `⚠️ *LaylaFlow workflow failed*`,
    `*Workflow:* ${params.workflowName}`,
    `*Status:* ${params.status}`,
    `*Error:* ${params.errorMessage}`,
    `*Time:* ${time}`,
    `*Execution ID:* \`${params.executionId}\``,
    ...(params.resumeUrl ? [`*Continue from failed step:* ${params.resumeUrl}`] : []),
  ].join('\n')
}
