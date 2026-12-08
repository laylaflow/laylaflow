import logger from '@/lib/logger'
import { listAgentOrchestrationUnfinalizedTerminalNodes, markAgentOrchestrationAuditFinalized, reconcileAgentOrchestrationLeases } from '@/services/agent-orchestration-store'
import { finalizeAiRunBudget, markAiRunProviderOutcomeUnknown } from '@/services/ai-budget'
import { finishAgentRunAudit } from '@/services/agent-run-audit'
import { openAgentExecutionSnapshot } from '@/services/agent-orchestration-snapshot'
import { supabaseAdmin } from '@/lib/db'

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
      const terminalNodes = await listAgentOrchestrationUnfinalizedTerminalNodes(AGENT_ORCHESTRATION_RECONCILIATION_BATCH)
      for (const node of terminalNodes) {
        try {
          const snapshot = openAgentExecutionSnapshot(node.snapshotCiphertext, {
            orgId: node.orgId, runId: node.runId, version: node.snapshotVersion,
          })
          if (snapshot.rootRunId !== node.rootRunId || snapshot.parentRunId !== node.parentRunId ||
              snapshot.depth !== node.depth || snapshot.userId !== node.userId || snapshot.orgId !== node.orgId) {
            throw new Error('ORCHESTRATION_SNAPSHOT_IDENTITY_MISMATCH')
          }
          const usage = snapshot.usage
          const { data: audit, error: auditReadError } = await supabaseAdmin.from('agent_runs')
            .select('id,status').eq('id', node.runId).eq('org_id', node.orgId).eq('user_id', node.userId).maybeSingle()
          if (auditReadError) throw new Error('AGENT_RUN_AUDIT_UNAVAILABLE')

          if (node.state === 'provider_outcome_unknown') {
            await markAiRunProviderOutcomeUnknown(node.orgId, node.runId)
            if (audit?.status === 'running') {
              await finishAgentRunAudit({
                runId: node.runId, orgId: node.orgId, userId: node.userId,
                status: 'failed', errorCode: 'PROVIDER_OUTCOME_UNKNOWN', budgetReserved: false,
                ...(usage ? {
                  promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, totalTokens: usage.totalTokens,
                  providerRequestIds: usage.providerRequestIds, usageReported: usage.usageReported,
                } : {}),
              })
            }
          } else {
            const completed = node.state === 'completed'
            const status = completed ? 'completed' as const : 'failed' as const
            const errorCode = completed ? undefined : node.lastErrorCode || (node.state === 'cancelled' ? 'AGENT_CANCELLED' : 'AGENT_EXECUTION_FAILED')
            const usageDetails = usage ? {
              inputTokens: usage.promptTokens, outputTokens: usage.completionTokens,
              cacheReadInputTokens: usage.cacheReadInputTokens, cacheWrite5mInputTokens: usage.cacheWrite5mInputTokens,
              cacheWrite1hInputTokens: usage.cacheWrite1hInputTokens, cacheWrite30mInputTokens: usage.cacheWrite30mInputTokens,
              cacheWrite12hInputTokens: usage.cacheWrite12hInputTokens, usageReported: usage.usageReported,
              providerRequestIds: usage.providerRequestIds, pricingRegion: usage.pricingRegion,
              pricingTier: usage.pricingTier, pricingRateType: usage.pricingRateType,
              allowServerPricingScopeFallback: false,
            } : {}
            if (audit?.status === 'running') {
              await finishAgentRunAudit({
                runId: node.runId, orgId: node.orgId, userId: node.userId,
                status, errorCode, budgetReserved: Boolean(snapshot.budgetTokens),
                ...(usage ? {
                  promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, totalTokens: usage.totalTokens,
                  cacheReadInputTokens: usage.cacheReadInputTokens, cacheWrite5mInputTokens: usage.cacheWrite5mInputTokens,
                  cacheWrite1hInputTokens: usage.cacheWrite1hInputTokens, cacheWrite30mInputTokens: usage.cacheWrite30mInputTokens,
                  cacheWrite12hInputTokens: usage.cacheWrite12hInputTokens, providerRequestIds: usage.providerRequestIds,
                  usageReported: usage.usageReported, pricingRegion: usage.pricingRegion, pricingTier: usage.pricingTier,
                  pricingRateType: usage.pricingRateType, allowServerPricingScopeFallback: false,
                } : {}),
              })
            } else if (!audit || audit.status === status) {
              await finalizeAiRunBudget(node.orgId, node.runId, usage?.totalTokens ?? 0, status, usageDetails)
            }
          }
          await markAgentOrchestrationAuditFinalized({ runId: node.runId, orgId: node.orgId })
        } catch (error) {
          logger.error({ runId: node.runId, orgId: node.orgId, state: node.state, error }, 'Terminal durable agent audit/budget reconciliation failed')
        }
      }
      if (result.requeued + result.unknownOutcomes + result.cancelled + result.failed > 0 || terminalNodes.length > 0) {
        logger.info({
          requeued: result.requeued,
          unknownOutcomes: result.unknownOutcomes,
          cancelled: result.cancelled,
          failed: result.failed,
          terminalAuditsReconciled: terminalNodes.length,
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
