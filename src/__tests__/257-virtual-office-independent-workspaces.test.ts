import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(path, 'utf8')

// The Office workspaces are a module family: one file per area plus a
// barrel. Contract markers may live in any member, so assertions read
// the family as a whole.
const readWorkspacesFamily = () => [
  'src/components/virtual-office/office-workspaces.tsx',
  'src/components/virtual-office/office-workspace-sidebar.tsx',
  'src/components/virtual-office/office-departments-panel.tsx',
  'src/components/virtual-office/office-workspace-primitives.tsx',
  'src/components/virtual-office/office-triggers-workspace.tsx',
  'src/components/virtual-office/office-integrations-workspace.tsx',
  'src/components/virtual-office/office-employees-workspace.tsx',
  'src/components/virtual-office/office-assigned-work-panel.tsx',
  'src/components/virtual-office/office-activity-workspace.tsx',
].map(read).join('\n')

describe('Independent LaylaFlow Virtual Office workspaces', () => {
  it('keeps Office navigation independent from the main workflow canvas', () => {
    const page = read('src/components/virtual-office/virtual-office-page.tsx')
    const workspaces = readWorkspacesFamily()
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
    }
    expect(page).toContain('overview: <div')
    expect(page).toContain("'assigned-work': <div")
    expect(page).toContain('workflows: <div')
    expect(page).toContain('triggers: <div')
    expect(page).toContain('integrations: <div')
    expect(page).toContain("'ai-employee': <div")
    expect(page).toContain("'execution-history': <div")
    expect(page).toContain('<OfficeAssignedWorkPanel assigneeUserId={selectedHumanDesk.userId}')
    expect(page).toContain('agentTaskBoard.tasks.map')
    expect(page).toContain('agentRunHistory.actions.map')
  })

  it('renders persisted trigger and integration inventory rather than placeholder records', () => {
    const triggerRoute = read('src/app/api/v1/virtual-office/triggers/route.ts')
    const workspaces = readWorkspacesFamily()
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
    const workspaces = readWorkspacesFamily()
    expect(workspaces).toContain("api.get<OfficeRole[]>('/api/v1/office-agent-roles')")
    expect(workspaces).toContain("api.post<OfficeRole>('/api/v1/office-agent-roles'")
    expect(workspaces).toContain("api.patch<OfficeRole>(`/api/v1/office-agent-roles/")
    expect(workspaces).toContain('toolPermissionsJson')
    expect(workspaces).toContain('<HireAgentButton')
  })

  it('registers all independent office node categories in the runtime and editor', () => {
    const runtime = read('src/services/virtual-office-runtime.ts')
    const studio = read('src/components/virtual-office/office-flow-model.ts')
    for (const type of [
      'manual_trigger', 'schedule_trigger', 'webhook_trigger', 'event_trigger',
      'ai_agent', 'ai_assistant', 'classifier', 'http_request', 'app_action',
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
    const studio = read('src/components/virtual-office/office-flow-node.tsx')
    expect(runtime).toContain('function officeOutputPorts(node: OfficeNode)')
    expect(runtime).toContain('OFFICE_GRAPH_PORT_INVALID')
    expect(runtime).toContain("node.type === 'switch'")
    expect(runtime).toContain("node.type === 'classifier'")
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
    const studio = read('src/components/virtual-office/office-node-config-panel.tsx')
    expect(runtime).toContain("'https://api.resend.com/emails'")
    expect(runtime).toContain("'https://api.sendgrid.com/v3/mail/send'")
    expect(runtime).toContain("'https://api.postmarkapp.com/email'")
    expect(runtime).toContain('executeHttpNode(emailConfig')
    expect(runtime).toContain('OFFICE_EMAIL_PROVIDER_REJECTED')
    expect(studio).toContain('Email delivery')
    expect(studio).toContain('Provider credential')
  })

  it('creates tenant-scoped human assignments and provides member-only task ownership', () => {
    const runtime = read('src/services/virtual-office-runtime.ts')
    const migration = read('supabase/migrations/0175_virtual_office_assigned_tasks.sql')
    const listRoute = read('src/app/api/v1/virtual-office/tasks/route.ts')
    const updateRoute = read('src/app/api/v1/virtual-office/tasks/[taskId]/route.ts')
    const panel = readWorkspacesFamily()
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
    const workspaces = readWorkspacesFamily()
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

  it('persists departments, scopes desk assignment by revision and filters the real floor', () => {
    const migration = read('supabase/migrations/0176_virtual_office_departments.sql')
    const departmentRoute = read('src/app/api/v1/virtual-office/departments/route.ts')
    const departmentDetail = read('src/app/api/v1/virtual-office/departments/[departmentId]/route.ts')
    const deskRoute = read('src/app/api/v1/virtual-office/desks/[deskId]/department/route.ts')
    const officeRoute = read('src/app/api/v1/virtual-office/route.ts')
    const desksService = read('src/services/virtual-office-agent-desks.ts')
    const page = read('src/components/virtual-office/virtual-office-page.tsx')
    const workspaces = readWorkspacesFamily()
    const floor = read('src/components/virtual-office/office-floor-plan.tsx')
    expect(migration).toContain('public.virtual_office_departments')
    expect(migration).toContain('FOREIGN KEY (org_id, department_id)')
    expect(migration).toContain('update_virtual_office_desk_department')
    expect(migration).toContain('sync_virtual_office_agent_department')
    expect(departmentRoute).toContain(".eq('org_id', ctx.orgId)")
    expect(departmentRoute).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(departmentDetail).toContain("status: z.enum(['active', 'archived'])")
    expect(deskRoute).toContain('p_expected_revision: parsed.data.expectedRevision')
    expect(deskRoute).toContain("error?.code === '40001'")
    expect(officeRoute).toContain("department_id, organization_members")
    expect(desksService).toContain('department_id')
    expect(page).toContain('setOfficeDepartments(result.data.departments || [])')
    expect(page).toContain('departmentFilterId')
    expect(page).toContain('floorDesks')
    expect(page).toContain('floorAgentDesks')
    expect(workspaces).toContain('OfficeDepartmentsPanel')
    expect(workspaces).toContain('onSelectDepartment')
    expect(floor).toContain('computeRooms')
    expect(page).toContain('departments={officeDepartments}')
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
