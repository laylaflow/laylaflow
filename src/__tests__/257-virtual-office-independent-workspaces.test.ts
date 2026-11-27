import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(path, 'utf8')

describe('Independent LaylaFlow Virtual Office workspaces', () => {
  it('keeps Office navigation independent from the main workflow canvas', () => {
    const page = read('src/components/virtual-office/virtual-office-page.tsx')
    const workspaces = read('src/components/virtual-office/office-workspaces.tsx')
    expect(page).toContain('<OfficeWorkspaceSidebar')
    expect(page).toContain("activeArea === 'floor'")
    expect(page).toContain("activeArea === 'studio'")
    expect(page).toContain("activeArea === 'triggers'")
    expect(page).toContain("activeArea === 'integrations'")
    expect(page).toContain("activeArea === 'employees'")
    expect(page).toContain("activeArea === 'activity'")
    expect(workspaces).toContain('data-testid="office-workspace-sidebar"')
    expect(page).not.toContain("navigate('canvas')")
    expect(page).not.toContain('Open workflow canvas')
  })

  it('provides the seven workstation inspector sections for human and AI desks', () => {
    const inspector = read('src/components/virtual-office/office-workstation-inspector.tsx')
    const page = read('src/components/virtual-office/virtual-office-page.tsx')
    for (const tab of ['overview', 'assigned-work', 'workflows', 'triggers', 'integrations', 'ai-employee', 'execution-history']) {
      expect(inspector).toContain(`id: '${tab}'`)
      expect(page).toContain(`'${tab}':`)
    }
    expect(page).toContain('<OfficeAssignedWorkPanel assigneeUserId={selectedHumanDesk.userId}')
    expect(page).toContain('agentTaskBoard.tasks.map')
    expect(page).toContain('agentRunHistory.actions.map')
  })

  it('renders persisted trigger and integration inventory rather than placeholder records', () => {
    const triggerRoute = read('src/app/api/v1/virtual-office/triggers/route.ts')
    const workspaces = read('src/components/virtual-office/office-workspaces.tsx')
    expect(triggerRoute).toContain(".from('virtual_office_workflows')")
    expect(triggerRoute).toContain(".from('virtual_office_webhooks')")
    expect(triggerRoute).toContain(".from('virtual_office_schedules')")
    expect(triggerRoute).toContain(".eq('org_id', ctx.orgId)")
    expect(workspaces).toContain("'/api/v1/virtual-office/triggers'")
    expect(workspaces).toContain("'/api/v1/credentials?pageSize=100'")
    expect(workspaces).toContain("'/api/v1/integrations'")
    expect(workspaces).toContain('data-testid="office-triggers-workspace"')
    expect(workspaces).toContain('data-testid="office-integrations-workspace"')
  })

  it('exposes configurable AI Employee roles and the governed hire action', () => {
    const workspaces = read('src/components/virtual-office/office-workspaces.tsx')
    expect(workspaces).toContain("api.get<OfficeRole[]>('/api/v1/office-agent-roles')")
    expect(workspaces).toContain("api.post<OfficeRole>('/api/v1/office-agent-roles'")
    expect(workspaces).toContain("api.patch<OfficeRole>(`/api/v1/office-agent-roles/")
    expect(workspaces).toContain('toolPermissionsJson')
    expect(workspaces).toContain('<HireAgentButton')
  })

  it('registers all independent office node categories in the runtime and editor', () => {
    const runtime = read('src/services/virtual-office-runtime.ts')
    const studio = read('src/components/virtual-office/office-workflow-studio.tsx')
    for (const type of [
      'manual_trigger', 'schedule_trigger', 'webhook_trigger', 'event_trigger',
      'ai_agent', 'ai_assistant', 'classifier', 'http_request',
      'condition', 'decision', 'switch', 'loop',
      'transform', 'filter', 'store', 'retrieve',
      'approval', 'assignment', 'notification', 'email',
      'output', 'report', 'external_api_response',
    ]) {
      expect(runtime).toContain(`'${type}'`)
      expect(studio).toContain(`type: '${type}'`)
    }
  })

  it('provides typed condition, switch and classifier ports and validates them at the API boundary', () => {
    const runtime = read('src/services/virtual-office-runtime.ts')
    const createRoute = read('src/app/api/v1/virtual-office/workflows/route.ts')
    const updateRoute = read('src/app/api/v1/virtual-office/workflows/[workflowId]/route.ts')
    const studio = read('src/components/virtual-office/office-workflow-studio.tsx')
    expect(runtime).toContain('function officeOutputPorts(node: OfficeNode)')
    expect(runtime).toContain('OFFICE_GRAPH_PORT_INVALID')
    expect(runtime).toContain("sourceNode.type === 'switch'")
    expect(runtime).toContain("sourceNode.type === 'classifier'")
    expect(createRoute).toContain('Connection uses an output port that does not exist')
    expect(updateRoute).toContain('Connection uses an output port that does not exist')
    expect(studio).toContain('title="True output"')
    expect(studio).toContain('title="False output"')
    expect(studio).toContain('id={route.id}')
    expect(studio).toContain('id="default"')
  })

  it('executes logic and data nodes with bounded collections and workflow-scoped persistence', () => {
    const runtime = read('src/services/virtual-office-runtime.ts')
    const storeMigration = read('supabase/migrations/0174_virtual_office_data_store.sql')
    expect(runtime).toContain('switchBranch(resolvedConfig, context)')
    expect(runtime).toContain("node.type === 'classifier'")
    expect(runtime).toContain("node.type === 'filter'")
    expect(runtime).toContain("node.type === 'loop'")
    expect(runtime).toContain("node.type === 'store'")
    expect(runtime).toContain("node.type === 'retrieve'")
    expect(runtime).toContain('Filter items')
    expect(runtime).toContain('Loop items')
    expect(runtime).toContain(".eq('org_id', orgId).eq('workflow_id', row.workflow_id).eq('store_key', key)")
    expect(storeMigration).toContain('PRIMARY KEY (org_id, workflow_id, store_key)')
    expect(storeMigration).toContain('ENABLE ROW LEVEL SECURITY')
    expect(storeMigration).toContain('TO service_role')
  })

  it('sends email only through a supported provider and a saved credential reference', () => {
    const runtime = read('src/services/virtual-office-runtime.ts')
    const studio = read('src/components/virtual-office/office-workflow-studio.tsx')
    expect(runtime).toContain("'https://api.resend.com/emails'")
    expect(runtime).toContain("'https://api.sendgrid.com/v3/mail/send'")
    expect(runtime).toContain("'https://api.postmarkapp.com/email'")
    expect(runtime).toContain('executeHttpNode(emailConfig')
    expect(runtime).toContain('OFFICE_EMAIL_PROVIDER_REJECTED')
    expect(studio).toContain('Saved credential')
    expect(studio).toContain('Email delivery')
    expect(studio).toContain('Provider credential')
  })

  it('creates tenant-scoped human assignments and provides member-only task ownership', () => {
    const runtime = read('src/services/virtual-office-runtime.ts')
    const migration = read('supabase/migrations/0175_virtual_office_assigned_tasks.sql')
    const listRoute = read('src/app/api/v1/virtual-office/tasks/route.ts')
    const updateRoute = read('src/app/api/v1/virtual-office/tasks/[taskId]/route.ts')
    const panel = read('src/components/virtual-office/office-workspaces.tsx')
    expect(runtime).toContain(".from('virtual_office_tasks').insert(")
    expect(migration).toContain('UNIQUE (run_id, node_id)')
    expect(migration).toContain('assignee_user_id uuid NOT NULL')
    expect(listRoute).toContain(".eq('org_id', ctx.orgId)")
    expect(listRoute).toContain(".eq('assignee_user_id', ctx.userId)")
    expect(updateRoute).toContain("String(task.assignee_user_id) !== ctx.userId")
    expect(updateRoute).toContain(".eq('status', task.status)")
    expect(panel).toContain('Accept task')
    expect(panel).toContain('Mark complete')
    expect(panel).toContain('Cancel task')
  })

  it('shows workflow run checkpoints, input/output, manager cancellation, safe retry and approvals', () => {
    const workspaces = read('src/components/virtual-office/office-workspaces.tsx')
    expect(workspaces).toContain('data-testid="office-run-detail"')
    expect(workspaces).toContain('Input payload')
    expect(workspaces).toContain('Recorded output')
    expect(workspaces).toContain("actOnRun(selectedRunId, 'cancel')")
    expect(workspaces).toContain("actOnRun(selectedRunId, 'retry')")
    expect(workspaces).toContain('OfficeAssignedWorkPanel canManage={canManage}')
    expect(workspaces).toContain("'/api/v1/virtual-office/runtime-approvals?limit=100'")
    expect(workspaces).toContain('if (canManage)')
    const page = read('src/components/virtual-office/virtual-office-page.tsx')
    expect(page).toContain('<OfficeActivityWorkspace canManage={canManageOffice} />')
  })

  it('keeps replay restrictions for nodes that may have external side effects', () => {
    const retry = read('src/app/api/v1/virtual-office/runs/[runId]/retry/route.ts')
    expect(retry).toContain("'condition', 'transform', 'output', 'notification'")
    expect(retry).not.toContain("'email'")
    expect(retry).not.toContain("'assignment'")
    expect(retry).not.toContain("'http_request'")
    expect(retry).toContain('Unknown provider outcomes must be reconciled, not replayed')
  })
})
