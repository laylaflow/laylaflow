import logger from '@/lib/logger'
import { listAgentOrchestrationUnknownOutcomes, markAgentOrchestrationUnknownOutcomeReconciled, reconcileAgentOrchestrationLeases } from '@/services/agent-orchestration-store'
import { markAiRunProviderOutcomeUnknown } from '@/services/ai-budget'
import { finishAgentRunAudit } from '@/services/agent-run-audit'

export const AGENT_ORCHESTRATION_RECONCILIATION_INTERVAL_MS = 15_000
export const AGENT_ORCHESTRATION_RECONCILIATION_BATCH = 100

let timer: ReturnType<typeof setInterval> | null = null
let inFlight: Promise<void> | null = null

/**
 * Worker-side lease reconciler. It never executes model or tool code: it only
 * returns expired, checkpoint-safe runs to the queue and permanently fences
 * ambiguous provider calls. Actual execution remains owned by the durable
 * orchestration executor, which must revalidate credentials and permissions.
 */
export async function reconcileExpiredAgentOrchestrationLeases(): Promise<void> {
  if (inFlight) return inFlight
  inFlight = (async () => {
    try {
      const result = await reconcileAgentOrchestrationLeases(AGENT_ORCHESTRATION_RECONCILIATION_BATCH)
      const unknownRuns = await listAgentOrchestrationUnknownOutcomes(AGENT_ORCHESTRATION_RECONCILIATION_BATCH)
      for (const run of unknownRuns) {
        try {
          await markAiRunProviderOutcomeUnknown(run.orgId, run.runId)
          await finishAgentRunAudit({
            runId: run.runId, orgId: run.orgId, userId: run.userId,
            status: 'failed', errorCode: 'PROVIDER_OUTCOME_UNKNOWN', budgetReserved: false,
          })
          await markAgentOrchestrationUnknownOutcomeReconciled({ runId: run.runId, orgId: run.orgId })
        } catch (error) {
          logger.error({ runId: run.runId, orgId: run.orgId, error }, 'Provider-unknown durable agent billing reconciliation failed')
        }
      }
      if (result.requeued + result.unknownOutcomes + result.cancelled + result.failed > 0 || unknownRuns.length > 0) {
        logger.info({
          requeued: result.requeued,
          unknownOutcomes: result.unknownOutcomes,
          cancelled: result.cancelled,
          failed: result.failed,
          providerUnknownAuditsReconciled: unknownRuns.length,
        }, 'Reconciled expired durable agent orchestration leases')
      }
    } catch (error) {
      logger.error({ error }, 'Durable agent orchestration lease reconciliation failed')
    }
  })()
  try {
    await inFlight
  } finally {
    inFlight = null
  }
}

export function startAgentOrchestrationReconciliation(): void {
  if (timer) return
  void reconcileExpiredAgentOrchestrationLeases()
  timer = setInterval(() => { void reconcileExpiredAgentOrchestrationLeases() }, AGENT_ORCHESTRATION_RECONCILIATION_INTERVAL_MS)
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) (timer as { unref: () => void }).unref()
  logger.info({
    intervalMs: AGENT_ORCHESTRATION_RECONCILIATION_INTERVAL_MS,
    batchSize: AGENT_ORCHESTRATION_RECONCILIATION_BATCH,
  }, 'Durable agent orchestration lease reconciler started')
}

export async function stopAgentOrchestrationReconciliation(): Promise<void> {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  if (inFlight) await inFlight
  logger.info('Durable agent orchestration lease reconciler stopped')
}
