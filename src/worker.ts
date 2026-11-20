import { requireValidEnv } from '@/lib/env'
import { startExecutionWorker, stopExecutionWorker } from '@/services/execution-worker'
import { startStuckExecutionCleanup, stopStuckExecutionCleanup } from '@/services/stuck-execution-cleanup'
import { startAgentMemorySweep, stopAgentMemorySweep } from '@/services/agent-memory-sweep'
import { startAgentRunSweep, stopAgentRunSweep } from '@/services/agent-run-sweep'
import { startAgentOrchestrationReconciliation, stopAgentOrchestrationReconciliation } from '@/services/agent-orchestration-reconciler'
import { startAgentOrchestrationExecutor, stopAgentOrchestrationExecutor } from '@/services/agent-orchestration-executor'
import { startReviewDigestSweep, stopReviewDigestSweep } from '@/services/review-digest'
import { startExecutionRetentionSweep, stopExecutionRetentionSweep } from '@/services/execution-retention-sweep'
import { startFailureAlertSweep, stopFailureAlertSweep } from '@/services/failure-alert-sweep'
import { startErrorWorkflowSweep, stopErrorWorkflowSweep } from '@/services/error-workflow-sweep'
import { startWebhookHealthSweep, stopWebhookHealthSweep } from '@/services/webhook-health-sweep'
import { startBackupSweep, stopBackupSweep } from '@/services/backup-sweep'
import { closeQueueManager } from '@/services/queue-manager'
import { reportError } from '@/lib/error-reporter'
import logger from '@/lib/logger'

requireValidEnv()
await startExecutionWorker()
startStuckExecutionCleanup()
startAgentMemorySweep()
startAgentRunSweep()
startAgentOrchestrationReconciliation()
startAgentOrchestrationExecutor()
startReviewDigestSweep()
startExecutionRetentionSweep()
startFailureAlertSweep()
startErrorWorkflowSweep()
startWebhookHealthSweep()
startBackupSweep()

let shutdownPromise: Promise<void> | null = null

const shutdown = (): Promise<void> => {
  if (!shutdownPromise) {
    shutdownPromise = (async () => {
      // Force-exit timeout: if closeQueueManager hangs, the worker
      // would never exit and the pod would be killed by the
      // orchestrator's grace period (usually 30s). We set a 10-second
      // timeout so the worker exits cleanly even if the queue is
      // stuck, logging the forced exit for debugging.
      const FORCE_EXIT_MS = parseInt(process.env.WORKER_SHUTDOWN_TIMEOUT_MS || '10000', 10)
      const forceExitTimer = setTimeout(() => {
        logger.error({ timeoutMs: FORCE_EXIT_MS }, 'Worker graceful shutdown timed out — forcing exit')
        process.exit(1)
      }, FORCE_EXIT_MS)
      // Don't let the timer keep the process alive.
      if (forceExitTimer.unref) forceExitTimer.unref()

      stopExecutionWorker()
      stopStuckExecutionCleanup()
      stopAgentMemorySweep()
      stopAgentRunSweep()
      await stopAgentOrchestrationExecutor()
      await stopAgentOrchestrationReconciliation()
      stopReviewDigestSweep()
      stopExecutionRetentionSweep()
      stopFailureAlertSweep()
      stopErrorWorkflowSweep()
      stopWebhookHealthSweep()
      stopBackupSweep()

      try {
        await closeQueueManager()
        clearTimeout(forceExitTimer)
        process.exit(0)
      } catch (error) {
        clearTimeout(forceExitTimer)
        logger.error({ error }, 'Worker graceful shutdown failed')
        process.exit(1)
      }
    })()
  }
  return shutdownPromise
}

process.on('SIGTERM', () => { void shutdown() })
process.on('SIGINT', () => { void shutdown() })

// Unhandled errors at the process level (anything that escaped the worker's
// per-job try/catch and the API handler wrapper). Forwarded to the
// vendor-neutral error reporter so the operator sees them in the webhook;
// the reportError call is fire-and-forget and never throws. We still let
// the default Node behavior continue (logged warning + non-zero exit for
// uncaughtException) — the report is in addition to, not instead of, the
// standard process lifecycle.
process.on('unhandledRejection', (reason) => {
  reportError(reason instanceof Error ? reason : new Error(String(reason ?? 'Unhandled rejection')), { service: 'worker:process:unhandledRejection' })
})
process.on('uncaughtException', (err) => {
  reportError(err, { service: 'worker:process:uncaughtException' })
  // Bun/Node default behaviour for uncaughtException is to log and continue
  // (Bun changed the default from process.exit(1) to continue). We do NOT
  // call process.exit here: the worker's graceful shutdown via SIGTERM/SIGINT
  // already handles cleanup, and exiting here would lose in-flight jobs.
  // Operators who want strict crash-on-uncaught behaviour can wrap the
  // worker in an orchestrator that restarts on non-zero exit.
})

logger.info('FlowPilot execution worker is running')

await new Promise<void>(() => {})
