import { requireValidEnv, redisUrlProblem } from '@/lib/env'
import { startExecutionWorker, stopExecutionWorker, drainActiveExecutions } from '@/services/execution-worker'
import { startStuckExecutionCleanup, stopStuckExecutionCleanup } from '@/services/stuck-execution-cleanup'
import { startAgentMemorySweep, stopAgentMemorySweep } from '@/services/agent-memory-sweep'
import { startAgentRunSweep, stopAgentRunSweep } from '@/services/agent-run-sweep'
import { startAgentOrchestrationReconciliation, stopAgentOrchestrationReconciliation } from '@/services/agent-orchestration-reconciler'
import { startAgentOrchestrationExecutor, stopAgentOrchestrationExecutor } from '@/services/agent-orchestration-executor'
import { startReviewDigestSweep, stopReviewDigestSweep } from '@/services/review-digest'
import { startBriefEmailSweep, stopBriefEmailSweep } from '@/services/laypilot-brief-email'
import { startApprovalExpiryAlertSweep, stopApprovalExpiryAlertSweep } from '@/services/approval-expiry-alerts'
import { startExecutionRetentionSweep, stopExecutionRetentionSweep } from '@/services/execution-retention-sweep'
import { startOfficeRetentionSweep, stopOfficeRetentionSweep } from '@/services/virtual-office/office-retention-sweep'
import { startOfficeCircuitBreaker, stopOfficeCircuitBreaker } from '@/services/virtual-office/office-circuit-breaker'
import { startFailureAlertSweep, stopFailureAlertSweep } from '@/services/failure-alert-sweep'
import { startGuardianKillSwitchSweep, stopGuardianKillSwitchSweep } from '@/services/guardian-kill-switch'
import { startAutoDiagnosisSweep, stopAutoDiagnosisSweep } from '@/services/auto-diagnosis-sweep'
import { startSocialPostLockSweep, stopSocialPostLockSweep } from '@/services/social-idempotency'
import { startTokenHealthSweep, stopTokenHealthSweep } from '@/services/token-health-monitor'
import { startErrorWorkflowSweep, stopErrorWorkflowSweep } from '@/services/error-workflow-sweep'
import { startAiDecisionSweep, stopAiDecisionSweep } from '@/services/ai-decision-sweep'
import { startWebhookHealthSweep, stopWebhookHealthSweep } from '@/services/webhook-health-sweep'
import { startEventDeliveryWorker } from '@/services/event-delivery-worker'
import { startWorkflowTriggerDeliveryWorker, stopWorkflowTriggerDeliveryWorker } from '@/services/workflow-trigger-delivery'
import { startEventReconciliationSweep, stopEventReconciliationSweep } from '@/services/event-reconciliation-sweep'
import { startBackupSweep, stopBackupSweep } from '@/services/backup-sweep'
import { startKnowledgeUploadWorker, stopKnowledgeUploadWorker } from '@/services/knowledge-upload-jobs'
import { startOfficeRunWorker, startOfficeRunSweep, stopOfficeRunSweep } from '@/services/virtual-office/office-run-worker'
import { closeQueueManager, pauseQueueIntake } from '@/services/queue-manager'
import { reportError } from '@/lib/error-reporter'
import logger from '@/lib/logger'
import { startWorkerHeartbeat } from '@/services/worker-heartbeat'

requireValidEnv()
// The worker is useless without its queue, so it refuses to start on a malformed REDIS_URL (the web server does not).
const redisProblem = redisUrlProblem()
if (redisProblem) throw new Error(redisProblem)
await startExecutionWorker()
startStuckExecutionCleanup()
startAgentMemorySweep()
startAgentRunSweep()
startAgentOrchestrationReconciliation()
startAgentOrchestrationExecutor()
startReviewDigestSweep()
startBriefEmailSweep()
startApprovalExpiryAlertSweep()
startExecutionRetentionSweep()
startOfficeRetentionSweep()
startOfficeCircuitBreaker()
startFailureAlertSweep()
startGuardianKillSwitchSweep()
startAutoDiagnosisSweep()
startSocialPostLockSweep()
startTokenHealthSweep()
startErrorWorkflowSweep()
startAiDecisionSweep()
startWebhookHealthSweep()
startBackupSweep()
startKnowledgeUploadWorker()
startEventDeliveryWorker()
startWorkflowTriggerDeliveryWorker()
startEventReconciliationSweep()
await startOfficeRunWorker()
startOfficeRunSweep()
const stopWorkerHeartbeat = await startWorkerHeartbeat()

let shutdownPromise: Promise<void> | null = null

const shutdown = (): Promise<void> => {
  if (!shutdownPromise) {
    shutdownPromise = (async () => {
      // Force-exit timeout: if closeQueueManager hangs, the worker
      // would never exit and the pod would be killed by the
      // orchestrator's grace period (usually 30s). We set a 25-second
      // timeout so the worker exits cleanly even if the queue is
      // stuck, logging the forced exit for debugging.
      const FORCE_EXIT_MS = parseInt(process.env.WORKER_SHUTDOWN_TIMEOUT_MS || '25000', 10)
      const forceExitTimer = setTimeout(() => {
        logger.error({ timeoutMs: FORCE_EXIT_MS }, 'Worker graceful shutdown timed out — forcing exit')
        process.exit(1)
      }, FORCE_EXIT_MS)
      // Don't let the timer keep the process alive.
      if (forceExitTimer.unref) forceExitTimer.unref()

      stopExecutionWorker()
      // Stop taking new jobs first, so the drain below only waits on work already started.
      try { await pauseQueueIntake() } catch (error) { logger.warn({ error }, 'Could not pause queue intake before drain') }
      const leftBehind = await drainActiveExecutions(Math.floor(FORCE_EXIT_MS * 0.6), Math.floor(FORCE_EXIT_MS * 0.85))
      if (leftBehind.length > 0) logger.error({ executionIds: leftBehind }, 'Shutdown: executions still running; their leases will expire for recovery')
      stopStuckExecutionCleanup()
      stopWorkflowTriggerDeliveryWorker()
      stopAgentMemorySweep()
      stopAgentRunSweep()
      await stopAgentOrchestrationExecutor()
      await stopAgentOrchestrationReconciliation()
      stopReviewDigestSweep()
      stopBriefEmailSweep()
      stopApprovalExpiryAlertSweep()
      stopExecutionRetentionSweep()
      stopOfficeRetentionSweep()
      stopOfficeCircuitBreaker()
      stopFailureAlertSweep()
      stopGuardianKillSwitchSweep()
      stopAutoDiagnosisSweep()
      stopSocialPostLockSweep()
      stopTokenHealthSweep()
      stopErrorWorkflowSweep()
      stopAiDecisionSweep()
      stopWebhookHealthSweep()
      stopBackupSweep()
      await stopKnowledgeUploadWorker()
      stopEventReconciliationSweep()
      stopOfficeRunSweep()
      try { await stopWorkerHeartbeat() } catch (error) { logger.warn({ err: error }, 'Worker heartbeat shutdown failed') }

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
// vendor-neutral error reporter so the operator sees them in the webhook.
//
// unhandledRejection: report and continue — one stray rejection does not
// mean the process is broken.
//
// uncaughtException (AUDIT fix M-7): report, then exit. The previous handler
// only reported and kept running, on the theory that exiting would lose
// in-flight jobs — but an uncaught exception means the event loop may be in
// an unknown state, and continuing risks corrupted sweeps, double execution
// and lease breaks. Lease expiry already reclaims in-flight jobs for the
// next worker (claim_execution fencing), so exiting is safe: the orchestrator
// restarts the process and recovery picks the work back up.
process.on('unhandledRejection', (reason) => {
  reportError(reason instanceof Error ? reason : new Error(String(reason ?? 'Unhandled rejection')), { service: 'worker:process:unhandledRejection' })
})
process.on('uncaughtException', (err) => {
  reportError(err, { service: 'worker:process:uncaughtException' })
  // Give the fire-and-forget report a moment to flush, then exit with a
  // non-zero code so orchestrators restart the worker.
  setTimeout(() => process.exit(1), 1_000)
})

logger.info('LaylaFlow execution worker is running')

await new Promise<void>(() => {})
