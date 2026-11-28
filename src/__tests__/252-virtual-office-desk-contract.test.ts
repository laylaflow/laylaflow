import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

function readSource(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8')
}

// The Node Studio is a module family: main component plus its extracted
// model, node renderer, config panel and run panels. Contract markers
// may live in any member, so assertions read the family as a whole.
function readStudioFamily(): string {
  return [
    'src/components/virtual-office/office-workflow-studio.tsx',
    'src/components/virtual-office/office-flow-model.ts',
    'src/components/virtual-office/office-flow-node.tsx',
    'src/components/virtual-office/office-node-config-panel.tsx',
    'src/components/virtual-office/office-run-panels.tsx',
  ].map(readSource).join('\n')
}

// The page's agent-inspector data logic lives in the useAgentOrchestration
// and useDeskDrag hooks; contract markers may live in the page or a hook.
function readPageFamily(): string {
  return [
    'src/components/virtual-office/virtual-office-page.tsx',
    'src/hooks/use-agent-orchestration.ts',
    'src/hooks/use-desk-drag.ts',
  ].map(readSource).join('\n')
}

describe('Virtual Office interactive desk contract', () => {
  it('renders an accessible floor plan with human and agent workstation selection', () => {
    const source = readSource('src/components/virtual-office/office-floor-plan.tsx')
    expect(source).toContain('data-testid="office-floor-plan"')
    expect(source).toContain('role="button"')
    expect(source).toContain('tabIndex={0}')
    expect(source).toContain('onSelectHuman(desk)')
    expect(source).toContain('onSelectAgent(desk)')
    expect(source).toContain('handleDeskKey')
  })

  it('keeps desk placement and workflow assignment backed by the revision-checked API', () => {
    const source = readSource('src/components/virtual-office/virtual-office-page.tsx')
    expect(source).toContain("api.patch(`/api/v1/virtual-office/desks/${encodeURIComponent(desk.id)}`")
    expect(source).toContain('expectedRevision: desk.revision')
    expect(source).toContain('assignedWorkflowId: workflowId')
    // One workstation inspector serves both human and AI desks.
    expect(source).toContain('OfficeWorkstationInspector')
    expect(source).toContain('selectedHumanDesk')
    expect(source).toContain('selectedAgentDesk')
  })

  it('clears inspector selections when a workstation disappears from the refreshed office', () => {
    const source = readSource('src/components/virtual-office/virtual-office-page.tsx')
    expect(source).toContain('!desks.some(desk => desk.id === selectedHumanDeskId)')
    expect(source).toContain('!agentDesks.some(desk => desk.id === selectedAgentDeskId)')
    expect(source).toContain('setSelectedHumanDeskId(null)')
    expect(source).toContain('setSelectedAgentDeskId(null)')
  })

  it('loads org-scoped agent delegation tree and shared task board for the selected agent run', () => {
    const source = readPageFamily()
    expect(source).toContain('/api/v1/ai/agent/orchestration/${encodeURIComponent(runId)}/tree')
    expect(source).toContain('/api/v1/ai/agent/orchestration/${encodeURIComponent(runId)}/board')
    expect(source).toContain('agentTree.children.map')
    expect(source).toContain('agentTaskBoard.tasks.map')
    expect(source).not.toContain('agentTaskBoard.tasks.slice')
    expect(source).toContain('generation !== agentRefreshGeneration.current')
    expect(source).toContain('setAgentOrchestrationLoading(false)')
    expect(source).toContain('setAgentRunHistoryLoading(false)')
  })

  it('loads recorded provider actions and the sanitized decision trace in the agent inspector', () => {
    const source = readPageFamily()
    expect(source).toContain("api.get<AgentRunHistoryRecord[]>('/api/v1/ai/agent/runs')")
    expect(source).toContain('run.id === runId')
    expect(source).toContain('agentRunHistory.actions.map')
    expect(source).not.toContain('agentRunHistory.actions.slice')
    expect(source).toContain('describeTrace(agentRunHistory.trace)')
    expect(source).toContain('office-agent-provider-trace')
  })

  it('shows lease timing and prevents misleading automatic-replay messaging for unknown provider outcomes', () => {
    const source = readSource('src/components/virtual-office/virtual-office-page.tsx')
    expect(source).toContain('node.leaseExpiresAt ? new Date(node.leaseExpiresAt).toLocaleTimeString()')
    expect(source).toContain("node.state === 'provider_outcome_unknown'")
    expect(source).toContain('automatic replay is blocked to avoid duplicate side effects')
  })

  it('cancels only through the existing durable orchestration cancellation endpoint', () => {
    const source = readPageFamily()
    expect(source).toContain('api.delete<{ runId: string; cancellationRequested: boolean }>')
    expect(source).toContain('/api/v1/ai/agent/orchestration/${encodeURIComponent(runId)}')
    expect(source).toContain('node.canCancel')
  })

  it('keeps Virtual Office independent from the main workflow canvas', () => {
    const source = readSource('src/components/virtual-office/virtual-office-page.tsx')
    expect(source).not.toContain("import { OfficeWorkflowBridge }")
    expect(source).not.toContain("navigate('canvas')")
    expect(source).not.toContain('Open workflow canvas')
    expect(source).toContain('OfficeWorkspaceSidebar')
    expect(readSource('src/components/virtual-office/office-workspace-sidebar.tsx')).toContain('Office Workspace')
  })

  it('does not render the legacy workflow bridge inside the office floor', () => {
    const source = readSource('src/components/virtual-office/virtual-office-page.tsx')
    expect(source).not.toContain('<OfficeWorkflowBridge />')
    expect(source).not.toContain("from './office-workflow-bridge'")
  })

  it('stores office workflows independently from canvas workflows', () => {
    const migration = readSource('supabase/migrations/0165_virtual_office_workflows.sql')
    const route = readSource('src/app/api/v1/virtual-office/workflows/route.ts')
    expect(migration).toContain('public.virtual_office_workflows')
    expect(route).toContain(".from('virtual_office_workflows')")
    expect(route).toContain('ctx.orgId')
    expect(route).toContain('OfficeDefinitionSchema')
    expect(route).toContain('Connections must reference existing nodes')
    expect(route).toContain('Only office administrators can create office workflows')
  })

  it('exposes independent office workflow creation and inventory in the office UI', () => {
    const source = readSource('src/components/virtual-office/virtual-office-page.tsx')
    expect(source).toContain('/api/v1/virtual-office/workflows?limit=100')
    expect(source).toContain("api.post<OfficeWorkflowSummary>('/api/v1/virtual-office/workflows'")
    expect(source).toContain('data-testid="office-workflows"')
    expect(source).toContain('Create office workflow')
    expect(source).toContain('Canvas independent')
    expect(source).not.toContain('<OfficeWorkflowBridge />')
    expect(source).not.toContain("navigate('canvas')")
  })

  it('saves office workflow edits with optimistic version fencing', () => {
    const route = readSource('src/app/api/v1/virtual-office/workflows/[workflowId]/route.ts')
    expect(route).toContain(".eq('org_id', ctx.orgId)")
    expect(route).toContain(".eq('version', expectedVersion)")
    expect(route).toContain('version: expectedVersion + 1')
    expect(route).toContain('Office workflow changed in another session')
    expect(route).toContain('Only office administrators can edit office workflows')
  })

  it('persists independent office runs, checkpoints, webhooks, schedules and approval leases', () => {
    const migration = readSource('supabase/migrations/0166_virtual_office_runtime.sql')
    expect(migration).toContain('public.virtual_office_runs')
    expect(migration).toContain('public.virtual_office_run_steps')
    expect(migration).toContain('public.virtual_office_webhooks')
    expect(migration).toContain('public.virtual_office_schedules')
    expect(migration).toContain('public.virtual_office_approvals')
    expect(migration).toContain('claim_virtual_office_run')
    expect(migration).toContain('heartbeat_virtual_office_run')
    expect(migration).toContain('lease_generation')
  })

  it('publishes workflow versions and schedules in one transaction', () => {
    const migration = readSource('supabase/migrations/0169_virtual_office_atomic_publish.sql')
    const route = readSource('src/app/api/v1/virtual-office/workflows/[workflowId]/publish/route.ts')
    expect(migration).toContain('publish_virtual_office_workflow')
    expect(migration).toContain('p_expected_version')
    expect(migration).toContain('INSERT INTO public.virtual_office_schedules')
    expect(route).toContain("supabaseAdmin.rpc('publish_virtual_office_workflow'")
    expect(route).toContain('validateOfficeWorkflowDefinition')
    expect(route).toContain("eq('status', 'active')")
  })

  it('keeps edited office workflow definitions unpublished until an explicit republish', () => {
    const route = readSource('src/app/api/v1/virtual-office/workflows/[workflowId]/route.ts')
    expect(route).toContain("status: 'draft'")
    expect(route).toContain('version: expectedVersion + 1')
    const ingress = readSource('src/app/api/office-hooks/[token]/route.ts')
    expect(ingress).toContain(".eq('status', 'active')")
  })

  it('executes independent office nodes with a fenced worker and governed AI/HTTP capabilities', () => {
    const runtime = readSource('src/services/virtual-office-runtime.ts')
    const worker = readSource('src/worker.ts')
    expect(runtime).toContain("const QUEUE = 'virtual-office-executions'")
    expect(runtime).toContain("supabaseAdmin.rpc('claim_virtual_office_run'")
    expect(runtime).toContain("supabaseAdmin.rpc('heartbeat_virtual_office_run'")
    expect(runtime).toContain('executeOfficeAgentNode')
    expect(runtime).toContain('gateAiModel')
    expect(runtime).toContain('reserveAiRunBudget')
    expect(runtime).toContain('startAgentRunAudit')
    expect(runtime).toContain('resolveNodeCredential')
    expect(runtime).toContain('safeFetch')
    expect(runtime).toContain('HTTP_HTTPS_REQUIRED')
    expect(runtime).toContain('outcome_unknown')
    expect(runtime).toContain('clearExecutionCredentialCache(runId)')
    expect(worker).toContain('startVirtualOfficeExecutionWorker')
    expect(worker).toContain('stopVirtualOfficeExecutionWorker')
  })

  it('requires valid graphs and active AI roles before manual execution', () => {
    const route = readSource('src/app/api/v1/virtual-office/workflows/[workflowId]/run/route.ts')
    expect(route).toContain('validateOfficeWorkflowDefinition')
    expect(route).toContain(".eq('org_id', ctx.orgId)")
    expect(route).toContain(".eq('status', 'active')")
    expect(route).toContain('An AI Employee node refers to a missing or disabled Office Agent role.')
  })

  it('supports office webhook state management without exposing stored token hashes', () => {
    const route = readSource('src/app/api/v1/virtual-office/workflows/[workflowId]/webhooks/[webhookId]/route.ts')
    expect(route).toContain('async PATCH')
    expect(route).toContain(".eq('workflow_id', params.workflowId)")
    expect(route).toContain(".eq('org_id', ctx.orgId)")
    expect(route).toContain('is_active')
    const studio = readSource('src/components/virtual-office/office-workflow-studio.tsx')
    expect(studio).toContain('setWebhookActive')
    expect(studio).toContain('Pause')
    expect(studio).toContain('Resume')
  })

  it('resolves office approvals and their paused execution atomically', () => {
    const migration = readSource('supabase/migrations/0170_virtual_office_atomic_approval.sql')
    const route = readSource('src/app/api/v1/virtual-office/approvals/[approvalId]/route.ts')
    expect(migration).toContain('resolve_virtual_office_approval')
    expect(migration).toContain("status = 'waiting_approval'")
    expect(route).toContain("supabaseAdmin.rpc('resolve_virtual_office_approval'")
    expect(route).toContain("requeue('virtual-office-executions'")
  })

  it('only retries failed runs with checkpointed nodes that cannot repeat external effects', () => {
    const route = readSource('src/app/api/v1/virtual-office/runs/[runId]/retry/route.ts')
    expect(route).toContain("run.status !== 'failed'")
    expect(route).toContain('SAFE_RETRY_NODE_TYPES')
    expect(route).toContain('Unknown provider outcomes must be reconciled, not replayed')
    expect(route).toContain("eq('status', 'failed')")
    expect(route).toContain("requeue('virtual-office-executions'")
    const studio = readStudioFamily()
    expect(studio).toContain('Retry failed run')
    expect(studio).toContain('/retry')
  })

  it('provides an independent visual studio with role, credential, trigger and run controls', () => {
    const studio = readStudioFamily()
    expect(studio).toContain('<ReactFlow')
    expect(studio).toContain('office-agent-role')
    expect(studio).toContain('office-http-credential')
    expect(studio).toContain('/api/v1/virtual-office/events')
    expect(studio).toContain('/api/v1/virtual-office/workflows/')
    expect(studio).toContain('office-flow-editor')
    expect(studio).toContain('Run detail')
  })

  it('uses Office Agent role permissions and the organization tool policy to build AI tools', () => {
    const runtime = readSource('src/services/virtual-office-runtime.ts')
    const broker = readSource('src/services/agent-tool-broker.ts')
    const studio = readSource('src/components/virtual-office/office-node-config-panel.tsx')
    expect(runtime).toContain('buildOfficeAgentTools')
    expect(runtime).toContain('SAFE_AGENT_READ_OPERATIONS')
    expect(runtime).toContain('SAFE_AGENT_PROPOSAL_OPERATIONS')
    expect(runtime).toContain('checkToolPermission(input.role')
    expect(runtime).toContain("checkToolPermission(input.role, permissionKey) !== 'autonomous'")
    expect(runtime).toContain("=== 'require_approval'")
    expect(runtime).toContain('limitToolCalls(allTools, policy.maxToolCalls)')
    expect(runtime).toContain('tools: effectiveTools')
    expect(broker).toContain('allowedProposalOperations?: Record<string, string[]>')
    expect(studio).toContain('office-agent-project')
    expect(studio).toContain('credentialIds: nextIds')
    expect(studio).toContain('Tools are role-scoped')
  })

  it('persists and displays internal Office Notification node events', () => {
    const migration = readSource('supabase/migrations/0172_virtual_office_notifications.sql')
    const runtime = readSource('src/services/virtual-office-runtime.ts')
    const route = readSource('src/app/api/v1/virtual-office/notifications/route.ts')
    const studio = readStudioFamily()
    expect(migration).toContain('public.virtual_office_notifications')
    expect(migration).toContain('UNIQUE (run_id, node_id)')
    expect(runtime).toContain("node.type === 'notification'")
    expect(runtime).toContain(".upsert({")
    expect(route).toContain(".eq('org_id', ctx.orgId)")
    expect(studio).toContain('Office notifications')
    expect(studio).toContain('/api/v1/virtual-office/notifications')
  })

  it('recovers an approval node if a worker exits between approval insertion and checkpointing', () => {
    const runtime = readSource('src/services/virtual-office-runtime.ts')
    expect(runtime).toContain("step.status === 'running' && step.node_type === 'approval'")
    expect(runtime).toContain("approval.status === 'pending'")
    expect(runtime).toContain("status: 'waiting_approval'")
    expect(runtime).toContain('APPROVAL_CHECKPOINT_MISSING')
  })

  it('atomically fences cancelled office runs and does not automatically retry uncertain side effects', () => {
    const migration = readSource('supabase/migrations/0171_virtual_office_run_cancellation.sql')
    const route = readSource('src/app/api/v1/virtual-office/runs/[runId]/cancel/route.ts')
    const retry = readSource('src/app/api/v1/virtual-office/runs/[runId]/retry/route.ts')
    expect(migration).toContain('cancel_virtual_office_run')
    expect(migration).toContain('lease_token = NULL')
    expect(migration).toContain('status = \'cancelled\'')
    expect(route).toContain("supabaseAdmin.rpc('cancel_virtual_office_run'")
    expect(retry).toContain("run.status !== 'failed'")
    expect(retry).toContain("'notification'")
    expect(retry).toContain('external side effect')
  })

  it('routes webhook, schedule and event deliveries only to their configured trigger nodes', () => {
    const runtime = readSource('src/services/virtual-office-runtime.ts')
    const webhookMigration = readSource('supabase/migrations/0173_virtual_office_webhook_node_binding.sql')
    const webhookCreate = readSource('src/app/api/v1/virtual-office/workflows/[workflowId]/webhooks/route.ts')
    const webhookIngress = readSource('src/app/api/office-hooks/[token]/route.ts')
    const manualRun = readSource('src/app/api/v1/virtual-office/workflows/[workflowId]/run/route.ts')
    const studio = readSource('src/components/virtual-office/office-workflow-studio.tsx')
    expect(webhookMigration).toContain('ADD COLUMN IF NOT EXISTS node_id text')
    expect(webhookCreate).toContain("node.type === 'webhook_trigger'")
    expect(webhookCreate).toContain('node_id: nodeId')
    expect(webhookIngress).toContain('endpoint.node_id')
    expect(webhookIngress).toContain('namespacedKey')
    expect(runtime).toContain("row.trigger_type === 'schedule' && triggerNodeId === node.id")
    expect(runtime).toContain("row.trigger_type === 'webhook' && triggerNodeId === node.id")
    expect(runtime).toContain("row.trigger_type === 'event'")
    expect(runtime).toContain("String(node.config.eventName || '').trim() === String(row.trigger_data.eventName || '').trim()")
    expect(manualRun).toContain("node.type === 'manual_trigger'")
    expect(studio).toContain('office-webhook-trigger-node')
    expect(studio).toContain('office-event-trigger-node')
  })

  it('clears credential caches for each nested AI Employee run', () => {
    const runtime = readSource('src/services/virtual-office-runtime.ts')
    expect(runtime).toContain('clearExecutionCredentialCache(agentRunId)')
    expect(runtime).toContain('clearExecutionCredentialCache(runId)')
  })

})
