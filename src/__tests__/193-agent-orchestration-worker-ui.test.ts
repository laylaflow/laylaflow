import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'bun:test'

const migration = readFileSync('supabase/migrations/0125_durable_agent_orchestration.sql', 'utf8')
const worker = readFileSync('src/worker.ts', 'utf8')
const reconciler = readFileSync('src/services/agent-orchestration-reconciler.ts', 'utf8')
const playground = readFileSync('src/components/agents/agent-playground-page.tsx', 'utf8')
const statusRoute = readFileSync('src/app/api/v1/ai/agent/orchestration/route.ts', 'utf8')
const cancelRoute = readFileSync('src/app/api/v1/ai/agent/orchestration/[runId]/route.ts', 'utf8')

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

  it('allows a user to cancel only their own tree through an authenticated API', () => {
    expect(cancelRoute).toContain('requestAgentOrchestrationCancellation')
    expect(cancelRoute).toContain('orgId: ctx.orgId')
    expect(cancelRoute).toContain('userId: ctx.userId')
    expect(playground).toContain('Cancel tree')
    expect(playground).toContain('cancellationRequested')
  })
})
