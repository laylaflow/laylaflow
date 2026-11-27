import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

function readSource(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8')
}

describe('Virtual Office interactive desk contract', () => {
  it('renders an accessible isometric office with human and agent workstation selection', () => {
    const source = readSource('src/components/virtual-office/office-isometric-floor.tsx')
    expect(source).toContain('data-testid="office-isometric-floor"')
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
    expect(source).toContain('office-human-inspector')
    expect(source).toContain('office-agent-inspector')
  })

  it('clears inspector selections when a workstation disappears from the refreshed office', () => {
    const source = readSource('src/components/virtual-office/virtual-office-page.tsx')
    expect(source).toContain('!desks.some(desk => desk.id === selectedHumanDeskId)')
    expect(source).toContain('!agentDesks.some(desk => desk.id === selectedAgentDeskId)')
    expect(source).toContain('setSelectedHumanDeskId(null)')
    expect(source).toContain('setSelectedAgentDeskId(null)')
  })

  it('loads org-scoped agent delegation tree and shared task board for the selected agent run', () => {
    const source = readSource('src/components/virtual-office/virtual-office-page.tsx')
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
    const source = readSource('src/components/virtual-office/virtual-office-page.tsx')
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
    expect(source).toContain('fenced from automatic replay to avoid duplicate side effects')
  })

  it('cancels only through the existing durable orchestration cancellation endpoint', () => {
    const source = readSource('src/components/virtual-office/virtual-office-page.tsx')
    expect(source).toContain('api.delete<{ runId: string; cancellationRequested: boolean }>')
    expect(source).toContain('/api/v1/ai/agent/orchestration/${encodeURIComponent(runId)}')
    expect(source).toContain('node.canCancel')
  })

  it('renders actual workflow edges and registered webhook endpoint state', () => {
    const source = readSource('src/components/virtual-office/office-workflow-bridge.tsx')
    expect(source).toContain("node.type === 'webhook_trigger'")
    expect(source).toContain('edges.slice(0, 20).map')
    expect(source).toContain('endpoint.is_active')
    expect(source).toContain('endpoint.trigger_count')
    expect(source).toContain("navigate('webhooks')")
  })

  it('makes each workflow connection an accessible action that opens its selected workflow and target node', () => {
    const source = readSource('src/components/virtual-office/office-workflow-bridge.tsx')
    expect(source).toContain('const openConnection = (edge: { source: string; target: string })')
    expect(source).toContain('selectWorkflow(workflow.id)')
    expect(source).toContain('setSelectedNode(edge.target)')
    expect(source).toContain('onClick={() => openConnection(edge)}')
    expect(source).toContain('aria-label={`Open workflow connection from ${sourceName} to ${targetName}`}')
  })

  it('fires test events through the production webhook ingress and restricts the control to active admin-managed endpoints', () => {
    const source = readSource('src/components/virtual-office/office-workflow-bridge.tsx')
    expect(source).toContain('/test-event')
    expect(source).toContain("user?.role === 'owner' || user?.role === 'admin'")
    expect(source).toContain('!endpoint.is_active')
    expect(source).toContain('testResult.executionId')
  })

  it('tracks accepted webhook tests against the persisted execution and node-error records', () => {
    const source = readSource('src/components/virtual-office/office-workflow-bridge.tsx')
    expect(source).toContain('trackExecution(result.data.executionId)')
    expect(source).toContain('executions.find(item => item.id === testResult.executionId)')
    expect(source).toContain('Execution status:')
    expect(source).toContain('recordedInDeliveryHistory')
    expect(source).toContain('nodeExecutions[testResult.executionId]')
    expect(source).toContain('failedNode.error.message')
  })

  it('keeps webhook test failures visible inline and identifies the provider event', () => {
    const source = readSource('src/components/virtual-office/office-workflow-bridge.tsx')
    expect(source).toContain('testErrorByEndpoint[endpoint.id]')
    expect(source).toContain('setTestResultByEndpoint(current => { const next = { ...current }; delete next[endpoint.id]; return next })')
    expect(source).toContain('Test trigger error:')
    expect(source).toContain('setTestErrorByEndpoint(current => ({ ...current, [endpoint.id]: message }))')
    expect(source).toContain('{testResult.provider} / {testResult.eventType}')
  })

  it('passes the selected workflow into the existing webhook management screen', () => {
    const source = readSource('src/components/webhooks/webhooks-page.tsx')
    expect(source).toContain('const selectedWorkflowId = useAppStore((state) => state.selectedWorkflowId)')
    expect(source).toContain('if (selected) setWorkflowId(selected.id)')
  })
})
