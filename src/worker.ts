import { requireValidEnv } from '@/lib/env'
import { startExecutionWorker, stopExecutionWorker } from '@/services/execution-worker'
import { startStuckExecutionCleanup, stopStuckExecutionCleanup } from '@/services/stuck-execution-cleanup'
import { startAgentMemorySweep, stopAgentMemorySweep } from '@/services/agent-memory-sweep'
import { startAgentRunSweep, stopAgentRunSweep } from '@/services/agent-run-sweep'
import { startReviewDigestSweep, stopReviewDigestSweep } from '@/services/review-digest'
import { startExecutionRetentionSweep, stopExecutionRetentionSweep } from '@/services/execution-retention-sweep'
import { startFailureAlertSweep, stopFailureAlertSweep } from '@/services/failure-alert-sweep'
import { startErrorWorkflowSweep, stopErrorWorkflowSweep } from '@/services/error-workflow-sweep'
import { startWebhookHealthSweep, stopWebhookHealthSweep } from '@/services/webhook-health-sweep'
import { startBackupSweep, stopBackupSweep } from '@/services/backup-sweep'
import { closeQueueManager } from '@/services/queue-manager'
import logger from '@/lib/logger'

requireValidEnv()
await startExecutionWorker()
startStuckExecutionCleanup()
startAgentMemorySweep()
startAgentRunSweep()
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
      stopExecutionWorker()
      stopStuckExecutionCleanup()
      stopAgentMemorySweep()
      stopAgentRunSweep()
      stopReviewDigestSweep()
      stopExecutionRetentionSweep()
      stopFailureAlertSweep()
      stopErrorWorkflowSweep()
      stopWebhookHealthSweep()
      stopBackupSweep()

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

logger.info('FlowPilot execution worker is running')

await new Promise<void>(() => {})
