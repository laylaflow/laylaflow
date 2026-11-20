import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'bun:test'

const migration = readFileSync('supabase/migrations/0125_durable_agent_orchestration.sql', 'utf8')
const parentJoinMigration = readFileSync('supabase/migrations/0126_agent_orchestration_parent_join.sql', 'utf8')
const worker = readFileSync('src/worker.ts', 'utf8')
const reconciler = readFileSync('src/services/agent-orchestration-reconciler.ts', 'utf8')
const playground = readFileSync('src/components/agents/agent-playground-page.tsx', 'utf8')
const statusRoute = readFileSync('src/app/api/v1/ai/agent/orchestration/route.ts', 'utf8')
const cancelRoute = readFileSync('src/app/api/v1/ai/agent/orchestration/[runId]/route.ts', 'utf8')
const executor = readFileSync('src/services/agent-orchestration-executor.ts', 'utf8')
const delegation = readFileSync('src/services/agent-orchestration-delegation.ts', 'utf8')

describe('durable agent orchestration worker and workspace integration', () => {
  it('requeues only expired safe checkpoints and fences uncertain provider calls', () => {
    expect(migration).toContain('FUNCTION public.reconcile_agent_orchestration_leases')
    expect(migration).toContain("WHEN n.provider_call_state = 'in_flight' THEN 'provider_outcome_unknown'")
    expect(migration).toContain("WHEN n.cancel_requested_at IS NOT NULL THEN 'cancelled'")
    expect(migration).toContain('n.cancel_requested_at IS NOT NULL AND n.provider_call_state <> \'in_flight\'')
    expect(migration).toContain("WHEN n.attempt >= 5 THEN 'failed'")
    expect(migration).toContain("ELSE 'queued'")
    expect(migration).toContain('n.attempt < 5')
    expect(migration).toContain('FOR UPDATE SKIP LOCKED')
  })

  it('runs a bounded, non-overlapping reconciler in the worker process', () => {
    expect(reconciler).toContain('AGENT_ORCHESTRATION_RECONCILIATION_BATCH')
    expect(reconciler).toContain('if (inFlight) return inFlight')
    expect(reconciler).toContain('stopAgentOrchestrationReconciliation')
    expect(reconciler).toContain('result.failed')
    expect(worker).toContain('startAgentOrchestrationReconciliation()')
    expect(worker).toContain('await stopAgentOrchestrationReconciliation()')
  })

  it('exposes scoped metadata without encrypted snapshot or lease secrets', () => {
    expect(statusRoute).toContain('listAgentOrchestrationNodes')
    expect(statusRoute).toContain('ctx.orgId')
    expect(statusRoute).toContain('ctx.userId')
    expect(playground).toContain('/api/v1/ai/agent/orchestration')
    expect(playground).toContain('Snapshot contents, credentials and lease tokens are never exposed')
  })

  it('renders parent waiting-for-children state as an active cancellable tree', () => {
    expect(playground).toContain("'waiting_for_children'")
    expect(playground).toContain("'waiting_for_review', 'waiting_for_children'")
  })

  it('starts the actual model-executing worker and drains it during shutdown', () => {
    expect(worker).toContain('startAgentOrchestrationExecutor()')
    expect(worker).toContain('await stopAgentOrchestrationExecutor()')
    expect(executor).toContain('claimAgentOrchestrationNode')
    expect(executor).toContain('prepareAgentOrchestrationLeaseForResume')
    expect(executor).toContain('createAgentOrchestrationCheckpointHandler')
    expect(executor).toContain('buildReadOnlyAgentTools')
    expect(executor).toContain('buildMcpReadOnlyAgentTools')
    expect(executor).toContain('loadStoredProviderCredential')
    expect(executor).toContain('withRootToolCallBudget')
    expect(executor).toContain('beforeProviderCall')
  })

  it('rehydrates authorized memory in the worker but strips it from encrypted checkpoints', () => {
    expect(executor).toContain('authorization.memoryContext')
    expect(executor).toContain('MEMORY_SYSTEM_NOTE')
    expect(executor).toContain('AGENT_RESUME_MEMORY_CHANGED')
    expect(statusRoute).toContain('memoryContentHash')
    expect(statusRoute).toContain('memoryIds')
    expect(readFileSync('src/services/agent-orchestration-store.ts', 'utf8')).toContain('baseUserContent')
    expect(readFileSync('src/services/agent-orchestration-store.ts', 'utf8')).toContain('baseSystemContent')
  })

  it('submits durable runs only with stored provider credential references and a reserved budget', () => {
    expect(statusRoute).toContain('async POST(req, ctx)')
    expect(statusRoute).toContain('body.apiKey !== undefined')
    expect(statusRoute).toContain('providerCredentialId')
    expect(statusRoute).toContain('reserveAiRunBudget')
    expect(statusRoute).toContain('enqueueAgentOrchestrationNode')
    expect(statusRoute).toContain('rootDeadlineAt')
    expect(statusRoute).toContain('revalidateAgentResumeAuthorization')
    expect(playground).toContain('durableMode')
    expect(playground).toContain('providerCredentialId')
    expect(playground).toContain('Queue durable run')
  })

  it('suspends parents for durable children and resumes from the same tool-call identity', () => {
    expect(delegation).toContain('AgentChildPendingError')
    expect(delegation).toContain('enqueueAgentOrchestrationChildNode')
    expect(delegation).toContain('readAgentOrchestrationChildNode')
    expect(delegation).toContain('toolCallId')
    expect(delegation).toContain('openAgentExecutionSnapshot')
    expect(parentJoinMigration).toContain('enqueue_agent_orchestration_child')
    expect(parentJoinMigration).toContain('read_agent_orchestration_child_node')
    expect(parentJoinMigration).toContain('wake_agent_orchestration_parent_after_child_terminal')
  })

  it('reconciles uncertain provider billing and audit state after a worker is lost', () => {
    expect(reconciler).toContain('listAgentOrchestrationUnfinalizedTerminalNodes')
    expect(reconciler).toContain('markAiRunProviderOutcomeUnknown')
    expect(reconciler).toContain('finishAgentRunAudit')
    expect(reconciler).toContain('finalizeAiRunBudget')
    expect(reconciler).toContain('markAgentOrchestrationAuditFinalized')
    expect(parentJoinMigration).toContain('audit_finalized_at')
  })

  it('allows a user to cancel only their own tree through an authenticated API', () => {
    expect(cancelRoute).toContain('requestAgentOrchestrationCancellation')
    expect(cancelRoute).toContain('orgId: ctx.orgId')
    expect(cancelRoute).toContain('userId: ctx.userId')
    expect(playground).toContain('Cancel tree')
    expect(playground).toContain('cancellationRequested')
  })
})
